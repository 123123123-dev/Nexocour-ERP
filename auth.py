import base64
import hashlib
import hmac
import ipaddress
import json
import secrets
import threading
import time
from urllib.parse import urlsplit

from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import options_to_json
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorAttachment,
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    UserVerificationRequirement,
)

from erp import ERPError


PASSWORD_ITERATIONS = 310_000
SESSION_SECONDS = 8 * 60 * 60
CHALLENGE_SECONDS = 2 * 60


class AuthManager:
    def __init__(self, erp):
        self.erp = erp
        self._lock = threading.RLock()
        self._sessions = {}
        self._challenges = {}
        self._login_attempts = {}
        with self.erp.connect() as conn:
            for role, password in (("admin", "admin111"), ("employee", "employ111")):
                key = f"{role}_password"
                if not conn.execute("SELECT 1 FROM app_settings WHERE key=?", (key,)).fetchone():
                    conn.execute(
                        "INSERT INTO app_settings(key, value) VALUES (?, ?)",
                        (key, self._hash_password(password)),
                    )

    @staticmethod
    def _hash_password(password):
        salt = secrets.token_bytes(16)
        digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PASSWORD_ITERATIONS)
        return f"pbkdf2_sha256${PASSWORD_ITERATIONS}${salt.hex()}${digest.hex()}"

    @staticmethod
    def _check_password(password, encoded):
        try:
            algorithm, rounds, salt, expected = encoded.split("$")
            if algorithm != "pbkdf2_sha256" or int(rounds) < 100_000:
                return False
            actual = hashlib.pbkdf2_hmac(
                "sha256", password.encode(), bytes.fromhex(salt), int(rounds)
            ).hex()
        except (ValueError, TypeError):
            return False
        return hmac.compare_digest(actual, expected)

    @staticmethod
    def _validate_password(password):
        if not isinstance(password, str) or not 8 <= len(password) <= 128:
            raise ERPError("Password must be between 8 and 128 characters")

    def login(self, role, password, client_key):
        if role not in ("admin", "employee"):
            raise ERPError("Choose admin or employee sign-in")
        if not isinstance(password, str) or len(password) > 256:
            raise ERPError("Password is invalid")
        now = time.time()
        with self._lock:
            failures, locked_until = self._login_attempts.get(client_key, (0, 0))
            if locked_until > now:
                raise ERPError("Too many sign-in attempts. Try again in one minute.", 429)
        with self.erp.connect() as conn:
            row = conn.execute(
                "SELECT value FROM app_settings WHERE key=?", (f"{role}_password",)
            ).fetchone()
        if not row:
            raise ERPError("Sign-in settings are unavailable", 500)
        if not self._check_password(password, row["value"]):
            with self._lock:
                failures, _ = self._login_attempts.get(client_key, (0, 0))
                failures += 1
                self._login_attempts[client_key] = (
                    (0, now + 60) if failures >= 5 else (failures, 0)
                )
            raise ERPError("Incorrect password")
        with self._lock:
            self._login_attempts.pop(client_key, None)
            session_role = (
                "admin-pending" if role == "admin" and self.has_biometrics() else role
            )
            return self._create_session(session_role)

    def _create_session(self, role):
        token = secrets.token_urlsafe(32)
        lifetime = CHALLENGE_SECONDS if role == "admin-pending" else SESSION_SECONDS
        self._sessions[token] = {"role": role, "expires": time.time() + lifetime}
        return token

    def role_for(self, token):
        if not token:
            return None
        with self._lock:
            session = self._sessions.get(token)
            if not session:
                return None
            if session["expires"] <= time.time():
                self._sessions.pop(token, None)
                return None
            return session["role"]

    def logout(self, token):
        with self._lock:
            self._sessions.pop(token, None)
            for key in [key for key in self._challenges if key[0] == token]:
                self._challenges.pop(key, None)

    def change_password(self, token, actor_role, current_password, new_password, target_role=None):
        self._validate_password(current_password)
        self._validate_password(new_password)
        target_role = target_role or actor_role
        if target_role not in ("admin", "employee") or (
            target_role != actor_role and actor_role != "admin"
        ):
            raise ERPError("You cannot change this password", 403)
        with self.erp.connect() as conn:
            row = conn.execute(
                "SELECT value FROM app_settings WHERE key=?", (f"{actor_role}_password",)
            ).fetchone()
            if not row or not self._check_password(current_password, row["value"]):
                raise ERPError("Current password is incorrect", 403)
            conn.execute(
                "UPDATE app_settings SET value=? WHERE key=?",
                (self._hash_password(new_password), f"{target_role}_password"),
            )
        with self._lock:
            revoked_roles = {target_role}
            if target_role == "admin":
                revoked_roles.add("admin-pending")
            for session_token, session in list(self._sessions.items()):
                if session["role"] in revoked_roles and session_token != token:
                    self._sessions.pop(session_token, None)

    def has_biometrics(self):
        with self.erp.connect() as conn:
            return conn.execute("SELECT EXISTS(SELECT 1 FROM admin_credentials)").fetchone()[0] == 1

    @staticmethod
    def _origin_details(host, origin):
        if not isinstance(host, str) or not isinstance(origin, str) or len(host) > 255:
            raise ERPError("Biometric sign-in is available only from this device")
        parsed_host = urlsplit(f"//{host}")
        parsed_origin = urlsplit(origin)
        if (
            parsed_host.username or parsed_host.password or parsed_host.path or
            parsed_host.query or parsed_host.fragment or not parsed_host.hostname or
            parsed_origin.scheme != "http" or parsed_origin.hostname != parsed_host.hostname or
            parsed_origin.port != parsed_host.port or parsed_origin.path or
            parsed_origin.query or parsed_origin.fragment or parsed_origin.username
        ):
            raise ERPError("Biometric sign-in is available only from this device")
        hostname = parsed_host.hostname.lower()
        try:
            is_loopback = ipaddress.ip_address(hostname).is_loopback
        except ValueError:
            is_loopback = hostname == "localhost"
        if not is_loopback:
            raise ERPError("Biometric sign-in requires localhost")
        return hostname, f"http://{host}"

    def _save_challenge(self, token, purpose, challenge, rp_id, origin):
        challenge_id = secrets.token_urlsafe(24)
        with self._lock:
            now = time.time()
            for key, value in list(self._challenges.items()):
                if value["expires"] <= now:
                    self._challenges.pop(key, None)
            self._challenges[(token, challenge_id)] = {
                "purpose": purpose,
                "challenge": challenge,
                "rp_id": rp_id,
                "origin": origin,
                "expires": now + CHALLENGE_SECONDS,
            }
        return challenge_id

    def registration_options(self, token, host, origin):
        rp_id, expected_origin = self._origin_details(host, origin)
        with self.erp.connect() as conn:
            credentials = self.erp._rows(conn, "SELECT credential_id FROM admin_credentials")
        options = generate_registration_options(
            rp_id=rp_id,
            rp_name="Nexocour ERP",
            user_id=b"nexocour-admin",
            user_name="admin",
            user_display_name="Nexocour administrator",
            authenticator_selection=AuthenticatorSelectionCriteria(
                authenticator_attachment=AuthenticatorAttachment.PLATFORM,
                resident_key=None,
                user_verification=UserVerificationRequirement.REQUIRED,
            ),
            exclude_credentials=[
                PublicKeyCredentialDescriptor(id=bytes(row["credential_id"]))
                for row in credentials
            ],
        )
        challenge_id = self._save_challenge(
            token, "register", options.challenge, rp_id, expected_origin
        )
        return {"challenge_id": challenge_id, "options": json.loads(options_to_json(options))}

    def finish_registration(self, token, host, origin, data):
        rp_id, expected_origin = self._origin_details(host, origin)
        challenge_id = data.get("challenge_id")
        if not isinstance(challenge_id, str):
            raise ERPError("Biometric enrollment challenge is invalid")
        with self._lock:
            challenge = self._challenges.pop((token, challenge_id), None)
        if not challenge or challenge["purpose"] != "register":
            raise ERPError("Biometric enrollment expired; please try again", 400)
        if challenge["rp_id"] != rp_id or challenge["origin"] != expected_origin:
            raise ERPError("Biometric enrollment origin changed; please try again")
        try:
            verified = verify_registration_response(
                credential=data.get("credential"),
                expected_challenge=challenge["challenge"],
                expected_rp_id=rp_id,
                expected_origin=expected_origin,
                require_user_verification=True,
            )
        except (WebAuthnException, ValueError, TypeError) as exc:
            raise ERPError("Biometric enrollment could not be verified") from exc
        with self.erp.connect() as conn:
            conn.execute(
                """INSERT INTO admin_credentials(credential_id, public_key, sign_count)
                   VALUES (?, ?, ?)""",
                (verified.credential_id, verified.credential_public_key, verified.sign_count),
            )

    def authentication_options(self, pending_token, host, origin):
        if self.role_for(pending_token) != "admin-pending":
            raise ERPError("Sign in with your administrator password first", 401)
        rp_id, expected_origin = self._origin_details(host, origin)
        with self.erp.connect() as conn:
            credentials = self.erp._rows(
                conn, "SELECT credential_id FROM admin_credentials ORDER BY id"
            )
        if not credentials:
            raise ERPError("Enroll a fingerprint from Admin settings before using it")
        options = generate_authentication_options(
            rp_id=rp_id,
            allow_credentials=[
                PublicKeyCredentialDescriptor(id=bytes(row["credential_id"]))
                for row in credentials
            ],
            user_verification=UserVerificationRequirement.REQUIRED,
        )
        challenge_id = self._save_challenge(
            pending_token, "authenticate", options.challenge, rp_id, expected_origin
        )
        return {"challenge_id": challenge_id, "options": json.loads(options_to_json(options))}

    def finish_authentication(self, pending_token, host, origin, data):
        if self.role_for(pending_token) != "admin-pending":
            raise ERPError("Sign in with your administrator password first", 401)
        rp_id, expected_origin = self._origin_details(host, origin)
        challenge_id = data.get("challenge_id")
        if not isinstance(challenge_id, str):
            raise ERPError("Biometric sign-in challenge is invalid")
        with self._lock:
            challenge = self._challenges.pop((pending_token, challenge_id), None)
        if not challenge or challenge["purpose"] != "authenticate":
            raise ERPError("Biometric sign-in expired; please try again", 400)
        if challenge["rp_id"] != rp_id or challenge["origin"] != expected_origin:
            raise ERPError("Biometric sign-in origin changed; please try again")
        credential = data.get("credential")
        if not isinstance(credential, dict) or not isinstance(credential.get("rawId"), str):
            raise ERPError("Biometric sign-in response is invalid")
        try:
            credential_id = base64.urlsafe_b64decode(
                credential["rawId"] + "=" * (-len(credential["rawId"]) % 4)
            )
        except (ValueError, TypeError) as exc:
            raise ERPError("Biometric sign-in response is invalid") from exc
        with self.erp.connect() as conn:
            row = conn.execute(
                "SELECT * FROM admin_credentials WHERE credential_id=?", (credential_id,)
            ).fetchone()
            if not row:
                raise ERPError("This fingerprint is not enrolled for this administrator", 403)
            try:
                verified = verify_authentication_response(
                    credential=credential,
                    expected_challenge=challenge["challenge"],
                    expected_rp_id=rp_id,
                    expected_origin=expected_origin,
                    credential_public_key=bytes(row["public_key"]),
                    credential_current_sign_count=row["sign_count"],
                    require_user_verification=True,
                )
            except (WebAuthnException, ValueError, TypeError) as exc:
                raise ERPError("Biometric sign-in could not be verified", 403) from exc
            conn.execute(
                "UPDATE admin_credentials SET sign_count=? WHERE id=?",
                (verified.new_sign_count, row["id"]),
            )
        with self._lock:
            return self._create_session("admin")

    def remove_biometrics(self):
        with self.erp.connect() as conn:
            conn.execute("DELETE FROM admin_credentials")

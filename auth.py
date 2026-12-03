import base64
import hashlib
import hmac
import ipaddress
import json
import os
import secrets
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


def validate_request_origin(host, origin):
    if not isinstance(host, str) or not isinstance(origin, str) or len(host) > 255:
        raise ERPError("Request origin is not allowed", 403)
    try:
        parsed_host = urlsplit(f"//{host}")
        parsed_origin = urlsplit(origin)
        host_port = parsed_host.port
        origin_port = parsed_origin.port
    except ValueError as exc:
        raise ERPError("Request origin is not allowed", 403) from exc
    if (
        parsed_host.username or parsed_host.password or parsed_host.path or
        parsed_host.query or parsed_host.fragment or not parsed_host.hostname or
        parsed_origin.scheme not in ("http", "https") or
        parsed_origin.hostname != parsed_host.hostname or
        origin_port != host_port or parsed_origin.path or
        parsed_origin.query or parsed_origin.fragment or parsed_origin.username or
        parsed_origin.password
    ):
        raise ERPError("Request origin is not allowed", 403)
    hostname = parsed_host.hostname.lower()
    try:
        is_loopback = ipaddress.ip_address(hostname).is_loopback
    except ValueError:
        is_loopback = hostname == "localhost"
    if is_loopback and parsed_origin.scheme == "http":
        return hostname

    app_origin = os.environ.get("APP_ORIGIN", "").rstrip("/")
    vercel_hosts = {
        value.lower()
        for value in (
            os.environ.get("VERCEL_URL", ""),
            os.environ.get("VERCEL_PROJECT_PRODUCTION_URL", ""),
        )
        if value
    }
    if (
        parsed_origin.scheme == "https"
        and (origin.rstrip("/") == app_origin if app_origin else False)
    ):
        return hostname
    if (
        parsed_origin.scheme == "https"
        and os.environ.get("VERCEL") == "1"
        and parsed_host.netloc.lower() in vercel_hosts
    ):
        return hostname
    raise ERPError("Request origin is not allowed", 403)


class AuthManager:
    def __init__(self, erp):
        self.erp = erp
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
        client_hash = hashlib.sha256(client_key.encode()).hexdigest()
        with self.erp.connect() as conn:
            attempt = conn.execute(
                "SELECT failures, locked_until FROM auth_login_attempts WHERE client_hash=?",
                (client_hash,),
            ).fetchone()
            if attempt and attempt["locked_until"] > now:
                raise ERPError("Too many sign-in attempts. Try again in one minute.", 429)
            row = conn.execute(
                "SELECT value FROM app_settings WHERE key=?", (f"{role}_password",)
            ).fetchone()
            if not row:
                raise ERPError("Sign-in settings are unavailable", 500)
            if not self._check_password(password, row["value"]):
                failures = (
                    attempt["failures"] + 1
                    if attempt and not attempt["locked_until"]
                    else 1
                )
                locked_until = now + 60 if failures >= 5 else 0
                conn.execute(
                    """INSERT INTO auth_login_attempts(client_hash, failures, locked_until)
                       VALUES (?, ?, ?) ON CONFLICT(client_hash) DO UPDATE SET
                       failures=excluded.failures, locked_until=excluded.locked_until""",
                    (client_hash, failures, locked_until),
                )
                invalid_password = True
            else:
                conn.execute(
                    "DELETE FROM auth_login_attempts WHERE client_hash=?", (client_hash,)
                )
                invalid_password = False
        if invalid_password:
            raise ERPError("Incorrect password")
        session_role = (
            "admin-pending" if role == "admin" and self.has_biometrics() else role
        )
        return self._create_session(session_role)

    def _create_session(self, role):
        token = secrets.token_urlsafe(32)
        lifetime = CHALLENGE_SECONDS if role == "admin-pending" else SESSION_SECONDS
        now = time.time()
        with self.erp.connect() as conn:
            conn.execute("DELETE FROM auth_sessions WHERE expires_at<=?", (now,))
            conn.execute("DELETE FROM auth_challenges WHERE expires_at<=?", (now,))
            conn.execute(
                "INSERT INTO auth_sessions(token_hash, role, expires_at) VALUES (?, ?, ?)",
                (self._token_hash(token), role, now + lifetime),
            )
        return token

    @staticmethod
    def _token_hash(token):
        return hashlib.sha256(token.encode()).hexdigest() if token else ""

    def role_for(self, token):
        if not token:
            return None
        token_hash = self._token_hash(token)
        with self.erp.connect() as conn:
            session = conn.execute(
                "SELECT role, expires_at FROM auth_sessions WHERE token_hash=?",
                (token_hash,),
            ).fetchone()
            if not session:
                return None
            if session["expires_at"] <= time.time():
                conn.execute("DELETE FROM auth_sessions WHERE token_hash=?", (token_hash,))
                return None
            return session["role"]

    def logout(self, token):
        token_hash = self._token_hash(token)
        if not token_hash:
            return
        with self.erp.connect() as conn:
            conn.execute("DELETE FROM auth_sessions WHERE token_hash=?", (token_hash,))
            conn.execute("DELETE FROM auth_challenges WHERE token_hash=?", (token_hash,))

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
            revoked_roles = [target_role]
            if target_role == "admin":
                revoked_roles.append("admin-pending")
            placeholders = ",".join("?" for _ in revoked_roles)
            conn.execute(
                f"""DELETE FROM auth_challenges WHERE token_hash IN
                    (SELECT token_hash FROM auth_sessions WHERE role IN ({placeholders})
                     AND token_hash!=?)""",
                (*revoked_roles, self._token_hash(token)),
            )
            conn.execute(
                f"""DELETE FROM auth_sessions WHERE role IN ({placeholders})
                    AND token_hash!=?""",
                (*revoked_roles, self._token_hash(token)),
            )

    def has_biometrics(self):
        with self.erp.connect() as conn:
            row = conn.execute(
                "SELECT EXISTS(SELECT 1 FROM admin_credentials) AS enabled"
            ).fetchone()
            return bool(row["enabled"])

    @staticmethod
    def _origin_details(host, origin):
        try:
            hostname = validate_request_origin(host, origin)
        except ERPError as exc:
            raise ERPError("Biometric sign-in origin is not allowed", 403) from exc
        return hostname, origin

    def _save_challenge(self, token, purpose, challenge, rp_id, origin):
        challenge_id = secrets.token_urlsafe(24)
        token_hash = self._token_hash(token)
        expires_at = time.time() + CHALLENGE_SECONDS
        with self.erp.connect() as conn:
            conn.execute("DELETE FROM auth_challenges WHERE expires_at<=?", (time.time(),))
            conn.execute(
                """INSERT INTO auth_challenges
                   (token_hash, challenge_id, purpose, challenge, rp_id, origin, expires_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (token_hash, challenge_id, purpose, challenge, rp_id, origin, expires_at),
            )
        return challenge_id

    def _consume_challenge(self, token, challenge_id):
        with self.erp.connect() as conn:
            return conn.execute(
                """DELETE FROM auth_challenges WHERE token_hash=? AND challenge_id=?
                   AND expires_at>? RETURNING purpose, challenge, rp_id, origin""",
                (self._token_hash(token), challenge_id, time.time()),
            ).fetchone()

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
        challenge = self._consume_challenge(token, challenge_id)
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
        challenge = self._consume_challenge(pending_token, challenge_id)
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
        return self._create_session("admin")

    def remove_biometrics(self):
        with self.erp.connect() as conn:
            conn.execute("DELETE FROM admin_credentials")

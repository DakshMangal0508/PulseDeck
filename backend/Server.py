import hmac
import asyncio
import base64
import ctypes
import copy
import hashlib
import ipaddress
import json
import os
import secrets
import socket
import sqlite3
import smtplib
import subprocess
import threading
import time
import urllib.parse
import urllib.request
import urllib.error
import winreg
import uuid
import re
import ssl
import tempfile
from datetime import datetime, timedelta
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
import paho.mqtt.client as mqtt
from zeroconf import IPVersion, ServiceInfo, Zeroconf
from websockets.sync.client import connect as websocket_connect
from email.message import EmailMessage
import win32con
from contextlib import contextmanager
import keyboard
import psutil
import uvicorn
import win32gui
import win32process
import win32crypt
from comtypes import CoInitialize, CoUninitialize
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from fastapi.middleware.cors import CORSMiddleware
from pycaw.pycaw import AudioUtilities
from winrt.windows.media.control import GlobalSystemMediaTransportControlsSessionManager as MediaManager
from winrt.windows.media.control import GlobalSystemMediaTransportControlsSessionPlaybackStatus


from validation import (
    AppLaunchPayload,
    ALLOWED_SHORTCUTS,
    is_custom_shortcut,
    is_single_custom_shortcut,
    HotkeyPayload,
    MediaPayload,
    ObsActionPayload,
    ObsConfigPayload,
    HomeAssistantConfigPayload,
    HomeAssistantActionPayload,
    MqttConfigPayload,
    MqttActionPayload,
    CustomActionsConfigPayload,
    CustomActionDefinitionPayload,
    CustomActionRunPayload,
    DiscordConfigPayload,
    DiscordActionPayload,
    ShortcutRecordingModifierPayload,
    VolumePayload,
)


def load_backend_env():
    """Load local backend settings without overriding process environment."""
    config_dir = os.getenv("PULSEDECK_CONFIG_DIR", "").strip()
    if config_dir:
        os.makedirs(config_dir, exist_ok=True)
        env_path = os.path.join(config_dir, ".env")
        if not os.path.exists(env_path):
            with open(env_path, "x", encoding="utf-8") as env_file:
                env_file.write(
                    "# Gmail SMTP for PulseDeck recovery email. Add your Gmail address and app password.\n"
                    "PULSEDECK_SMTP_HOST=smtp.gmail.com\n"
                    "PULSEDECK_SMTP_PORT=587\n"
                    "PULSEDECK_SMTP_USERNAME=\n"
                    "PULSEDECK_SMTP_PASSWORD=\n"
                    "PULSEDECK_SMTP_FROM=\n"
                    "PULSEDECK_SMTP_USE_SSL=false\n"
                    "PULSEDECK_SMTP_STARTTLS=true\n"
                )
    else:
        env_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
    try:
        with open(env_path, "r", encoding="utf-8-sig") as env_file:
            for line in env_file:
                stripped = line.strip()
                if not stripped or stripped.startswith("#") or "=" not in stripped:
                    continue
                name, value = stripped.split("=", 1)
                name = name.strip()
                value = value.strip()
                if name and name not in os.environ:
                    if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
                        value = value[1:-1]
                    os.environ[name] = value
    except FileNotFoundError:
        pass


load_backend_env()


FRONTEND_PUBLIC_URL = os.getenv("PULSEDECK_FRONTEND_URL", "").strip().rstrip("/")
SMTP_HOST = os.getenv("PULSEDECK_SMTP_HOST", "").strip()
SMTP_PORT = int(os.getenv("PULSEDECK_SMTP_PORT", "587"))
SMTP_USERNAME = os.getenv("PULSEDECK_SMTP_USERNAME", "").strip()
SMTP_PASSWORD = os.getenv("PULSEDECK_SMTP_PASSWORD", "")
SMTP_FROM = os.getenv("PULSEDECK_SMTP_FROM", SMTP_USERNAME).strip()
SMTP_USE_SSL = os.getenv("PULSEDECK_SMTP_USE_SSL", "false").strip().casefold() in {"1", "true", "yes", "on"}
SMTP_STARTTLS = os.getenv("PULSEDECK_SMTP_STARTTLS", "true").strip().casefold() in {"1", "true", "yes", "on"}
EMAIL_RECOVERY_CONFIGURED = bool(SMTP_HOST and SMTP_FROM and (SMTP_USE_SSL or SMTP_STARTTLS))
ALLOW_REMOTE_ACCOUNT_SETUP = os.getenv("PULSEDECK_ALLOW_REMOTE_SETUP", "false").strip().casefold() in {"1", "true", "yes", "on"}
API_TOKEN = os.getenv("PULSEDECK_API_TOKEN", "")
AUTH_SESSION_KEY = secrets.token_hex(32)
AUTH_DIR = os.path.abspath(os.getenv(
    "PULSEDECK_DATA_DIR",
    os.path.join(os.environ["LOCALAPPDATA"], "PulseDeck")
    if os.environ.get("LOCALAPPDATA")
    else os.path.join(os.path.expanduser("~"), ".pulsedeck"),
))
os.makedirs(AUTH_DIR, exist_ok=True)
AUTH_DB_PATH = os.path.join(AUTH_DIR, "accounts.sqlite3")
PHONE_TLS_CERT_PATH = os.path.join(AUTH_DIR, "phone-api-cert.pem")
PHONE_TLS_KEY_PATH = os.path.join(AUTH_DIR, "phone-api-key.dpapi")
PHONE_WALLPAPER_DIR = os.path.join(AUTH_DIR, "phone-wallpapers")
os.makedirs(PHONE_WALLPAPER_DIR, exist_ok=True)
PHONE_DASHBOARD_SETTINGS_PATH = os.path.join(AUTH_DIR, "phone-dashboard.json")
PHONE_DASHBOARD_SETTINGS_LOCK = threading.Lock()
PHONE_DASHBOARD_SETTINGS_REVISION = 0
OBS_SETTINGS_PATH = os.path.join(AUTH_DIR, "obs-integration.json")
OBS_SETTINGS_LOCK = threading.Lock()
OBS_STATUS_LOCK = threading.Lock()
OBS_STATUS_REFRESH_LOCK = threading.Lock()
OBS_STATUS_CACHE = {"updated_at": 0.0, "data": None}
OBS_STATUS_CACHE_SECONDS = 3.0
HOME_ASSISTANT_SETTINGS_PATH = os.path.join(AUTH_DIR, "home-assistant-integration.json")
HOME_ASSISTANT_SETTINGS_LOCK = threading.Lock()
HOME_ASSISTANT_STATUS_LOCK = threading.Lock()
HOME_ASSISTANT_STATUS_REFRESH_LOCK = threading.Lock()
HOME_ASSISTANT_STATUS_CACHE = {"updated_at": 0.0, "data": None}
HOME_ASSISTANT_STATUS_CACHE_SECONDS = 15.0
MQTT_SETTINGS_PATH = os.path.join(AUTH_DIR, "mqtt-integration.json")
MQTT_SETTINGS_LOCK = threading.Lock()
MQTT_STATUS_LOCK = threading.Lock()
MQTT_STATUS_REFRESH_LOCK = threading.Lock()
MQTT_STATUS_CACHE = {"updated_at": 0.0, "data": None}
MQTT_STATUS_CACHE_SECONDS = 15.0
CUSTOM_ACTIONS_SETTINGS_PATH = os.path.join(AUTH_DIR, "custom-phone-actions.json")
CUSTOM_ACTIONS_SETTINGS_LOCK = threading.Lock()
DISCORD_SETTINGS_PATH = os.path.join(AUTH_DIR, "discord-integration.json")
DISCORD_SETTINGS_LOCK = threading.Lock()
PHONE_DASHBOARD_SECTIONS = {"player", "clock", "timer", "checklist", "notes", "volume", "shortcuts", "apps", "obs", "home_assistant", "mqtt", "custom_actions", "discord"}
PHONE_DASHBOARD_DEFAULT_ORDER = ["player", "clock", "volume", "shortcuts", "apps", "obs", "home_assistant", "mqtt", "custom_actions", "discord"]
PHONE_DASHBOARD_GRID_COLUMNS = 12
PHONE_DASHBOARD_GRID_ROWS = 6
PHONE_DASHBOARD_WIDGET_DEFAULTS = {"player": (6, 3), "clock": (4, 2), "timer": (4, 3), "checklist": (4, 3), "notes": (6, 3), "volume": (6, 2), "shortcuts": (6, 2), "apps": (6, 2), "obs": (6, 3), "home_assistant": (6, 3), "mqtt": (6, 3), "custom_actions": (6, 3), "discord": (6, 3)}
PHONE_DASHBOARD_WIDGET_LEGACY_DEFAULTS = {"player": (12, 8), "clock": (12, 5), "timer": (6, 10), "checklist": (6, 10), "notes": (12, 12), "volume": (12, 12), "shortcuts": (12, 16), "apps": (12, 8), "obs": (12, 16), "home_assistant": (12, 16), "mqtt": (12, 12), "custom_actions": (12, 12), "discord": (12, 8)}
PHONE_DASHBOARD_DEFAULT_LAUNCHER_APPS = ["spotify", "chrome", "vscode", "explorer", "notepad"]
STATUS_CACHE_LOCK = threading.Lock()
STATUS_CACHE = {}
STATUS_REFRESH_LOCKS = [threading.Lock() for _ in range(16)]
STATUS_REFRESHING: set[str] = set()
STATUS_REFRESH_SLOTS = threading.BoundedSemaphore(4)
MEDIA_MANAGER_TIMEOUT_SECONDS = 2.0
MEDIA_PLAYER_TIMEOUT_SECONDS = 1.5
SPOTIFY_STATUS_CACHE_LOCK = threading.Lock()
SPOTIFY_STATUS_CACHE = {"attempted_at": 0.0, "data": None, "refreshing": False}
ARTWORK_LOOKUPS: set[str] = set()
ARTWORK_LOOKUPS_LOCK = threading.Lock()
ARTWORK_LOOKUP_ATTEMPTS: dict[str, float] = {}
ARTWORK_LOOKUP_RETRY_SECONDS = 300
ARTWORK_LOOKUP_SLOTS = threading.BoundedSemaphore(2)
ARTWORK_RESULTS: dict[str, str] = {}
ARTWORK_RESULTS_LIMIT = 64
ARTWORK_RESULTS_BYTES_LIMIT = 16 * 1024 * 1024
AUTH_SESSIONS: dict[str, str] = {}
AUTH_SESSION_TYPES: dict[str, str] = {}
AUTH_ATTEMPTS: dict[str, list[float]] = {}
AUTH_PAIRINGS: dict[str, tuple[str, float]] = {}
RECOVERY_REQUEST_ATTEMPTS: dict[str, list[float]] = {}
AUTH_LOCK = threading.Lock()
PAIRING_LOCK = threading.Lock()
PAIRING_TTL_SECONDS = 300
SERVER_INSTANCE_ID = uuid.uuid4().hex
SERVER_INSTANCE_STARTED_AT = str(time.time_ns())
PASSWORD_HASH_ROUNDS = 310_000


def protect_windows_data(data: bytes, description: str) -> bytes:
    """Return DPAPI ciphertext across pywin32 versions with bytes or tuple results."""
    result = win32crypt.CryptProtectData(data, description, None, None, None, 0)
    protected = result[1] if isinstance(result, tuple) else result
    if not isinstance(protected, bytes):
        raise TypeError("Windows DPAPI returned an invalid protected-data value")
    return protected


def unprotect_windows_data(data: bytes) -> bytes:
    """Return DPAPI plaintext across pywin32 versions with bytes or tuple results."""
    result = win32crypt.CryptUnprotectData(data, None, None, None, 0)
    unprotected = result[1] if isinstance(result, tuple) else result
    if not isinstance(unprotected, bytes):
        raise TypeError("Windows DPAPI returned an invalid unprotected-data value")
    return unprotected


def ensure_phone_tls_identity():
    """Create a stable self-signed host certificate with its private key protected by DPAPI."""
    cert = None
    private_key = None
    try:
        with open(PHONE_TLS_CERT_PATH, "rb") as certificate_file:
            cert = x509.load_pem_x509_certificate(certificate_file.read())
        with open(PHONE_TLS_KEY_PATH, "rb") as key_file:
            protected_key = base64.b64decode(key_file.read(), validate=True)
        key_pem = unprotect_windows_data(protected_key)
        private_key = serialization.load_pem_private_key(key_pem, password=None)
        if cert.public_key().public_numbers() != private_key.public_key().public_numbers():
            raise ValueError("Certificate and private key do not match")
    except Exception:
        private_key = ec.generate_private_key(ec.SECP256R1())
        subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "PulseDeck Phone API")])
        now = datetime.utcnow()
        cert = (
            x509.CertificateBuilder()
            .subject_name(subject)
            .issuer_name(subject)
            .public_key(private_key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=5))
            .not_valid_after(now + timedelta(days=3650))
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.SubjectAlternativeName([
                x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address("127.0.0.1")),
                x509.IPAddress(ipaddress.ip_address("::1")),
            ]), critical=False)
            .sign(private_key, hashes.SHA256())
        )
        key_pem = private_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        protected_key = protect_windows_data(key_pem, "PulseDeck phone API TLS key")
        certificate_tmp = PHONE_TLS_CERT_PATH + ".tmp"
        key_tmp = PHONE_TLS_KEY_PATH + ".tmp"
        try:
            with open(certificate_tmp, "wb") as certificate_file:
                certificate_file.write(cert.public_bytes(serialization.Encoding.PEM))
            with open(key_tmp, "wb") as key_file:
                key_file.write(base64.b64encode(protected_key))
            os.replace(certificate_tmp, PHONE_TLS_CERT_PATH)
            os.replace(key_tmp, PHONE_TLS_KEY_PATH)
        finally:
            for temporary_path in (certificate_tmp, key_tmp):
                try:
                    os.unlink(temporary_path)
                except FileNotFoundError:
                    pass
    return cert, private_key


PHONE_TLS_CERT, _PHONE_TLS_PRIVATE_KEY = ensure_phone_tls_identity()
PHONE_TLS_FINGERPRINT = hashlib.sha256(PHONE_TLS_CERT.public_bytes(serialization.Encoding.DER)).hexdigest()

SPOTIFY_CLIENT_ID = os.getenv("PULSEDECK_SPOTIFY_CLIENT_ID", "").strip()
SPOTIFY_CLIENT_SECRET = os.getenv("PULSEDECK_SPOTIFY_CLIENT_SECRET", "").strip()
SPOTIFY_REDIRECT_URI = os.getenv(
    "PULSEDECK_SPOTIFY_REDIRECT_URI",
    "http://127.0.0.1:8000/api/spotify/callback",
).strip()
SPOTIFY_SCOPES = "user-read-playback-state user-read-currently-playing user-modify-playback-state"
SPOTIFY_OAUTH_STATES: dict[str, float] = {}
SPOTIFY_LOCK = threading.Lock()


class AccountCredentials(BaseModel):
    username: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=10, max_length=256)
    email: str | None = Field(default=None, max_length=254)
    device_name: str | None = Field(default=None, max_length=80)


class RecoveryRequest(BaseModel):
    identifier: str = Field(min_length=3, max_length=254)


class RecoveryCompletion(BaseModel):
    token: str = Field(min_length=32, max_length=128)
    password: str = Field(min_length=10, max_length=256)


class RecoveryEmailRequest(BaseModel):
    email: str = Field(min_length=3, max_length=254)


class RecoveryEmailVerification(BaseModel):
    token: str = Field(min_length=32, max_length=128)


class AccountProfileUpdate(BaseModel):
    username: str = Field(min_length=1, max_length=254)
    display_name: str = Field(default="", max_length=80)
    email: str = Field(default="", max_length=254)
    phone_number: str = Field(default="", max_length=32)
    profile_photo: str | None = Field(default=None, max_length=1_500_000)


class PairingRequest(BaseModel):
    code: str = Field(min_length=32, max_length=64)
    device_name: str | None = Field(default=None, max_length=80)


class PhoneLoginRequest(AccountCredentials):
    device_name: str = Field(min_length=1, max_length=80)


class PhonePresence(BaseModel):
    battery: int = Field(ge=0, le=100)
    wifi_connected: bool
    bluetooth_enabled: bool
    connection_type: str = Field(default="wifi", max_length=16)


class PhoneTelemetry(BaseModel):
    device_id: str = Field(min_length=32, max_length=32)
    timestamp: int
    battery: int = Field(ge=0, le=100)
    wifi_connected: bool
    bluetooth_enabled: bool
    connection_type: str = Field(default="bluetooth", max_length=16)
    signature: str = Field(min_length=64, max_length=64)


class PhoneWallpaper(BaseModel):
    data_url: str = Field(min_length=32, max_length=2_100_000)


class PhoneDashboardSettings(BaseModel):
    layouts: dict[str, dict] = Field(default_factory=dict)
    launcher_apps: dict[str, list[str]] = Field(default_factory=dict)
    workspaces: list[dict] = Field(default_factory=list, max_length=32)


@contextmanager
def auth_db():
    connection = sqlite3.connect(AUTH_DB_PATH, timeout=5)
    try:
        connection.execute(
            "CREATE TABLE IF NOT EXISTS account (id INTEGER PRIMARY KEY CHECK (id = 1), username TEXT NOT NULL UNIQUE, salt BLOB NOT NULL, password_hash BLOB NOT NULL, email TEXT, email_verified INTEGER NOT NULL DEFAULT 0)"
        )
        connection.execute("CREATE UNIQUE INDEX IF NOT EXISTS account_username_unique_nocase ON account(username COLLATE NOCASE)")
        account_columns = {row[1] for row in connection.execute("PRAGMA table_info(account)")}
        if "email" not in account_columns:
            connection.execute("ALTER TABLE account ADD COLUMN email TEXT")
        if "email_verified" not in account_columns:
            connection.execute("ALTER TABLE account ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0")
        for column in ("display_name", "account_email", "phone_number", "profile_photo"):
            if column not in account_columns:
                connection.execute(f"ALTER TABLE account ADD COLUMN {column} TEXT")
        connection.execute(
            "UPDATE account SET account_email = username WHERE account_email IS NULL AND instr(username, '@') > 1 AND instr(username, '.') > instr(username, '@')"
        )
        connection.execute(
            "CREATE TABLE IF NOT EXISTS api_sessions (token_hash TEXT PRIMARY KEY, username TEXT NOT NULL, created_at REAL NOT NULL, session_type TEXT NOT NULL DEFAULT 'pc')"
        )
        connection.execute(
            "CREATE TABLE IF NOT EXISTS spotify_credentials (id INTEGER PRIMARY KEY CHECK (id = 1), access_token TEXT NOT NULL, refresh_token TEXT NOT NULL, expires_at REAL NOT NULL)"
        )
        connection.execute(
            "CREATE TABLE IF NOT EXISTS account_recovery_tokens (token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL, purpose TEXT NOT NULL, email TEXT, created_at REAL NOT NULL, expires_at REAL NOT NULL)"
        )
        connection.execute(
            "CREATE TABLE IF NOT EXISTS phone_details (device_id TEXT PRIMARY KEY, battery INTEGER, wifi_connected INTEGER, bluetooth_enabled INTEGER, connection_type TEXT, wallpaper_updated_at REAL, reported_at REAL)"
        )
        session_columns = {row[1] for row in connection.execute("PRAGMA table_info(api_sessions)")}
        if "session_type" not in session_columns:
            connection.execute(
                "ALTER TABLE api_sessions ADD COLUMN session_type TEXT NOT NULL DEFAULT 'legacy'"
            )
        for column, declaration in (
            ("device_id", "TEXT"),
            ("device_name", "TEXT"),
            ("last_seen", "REAL"),
        ):
            if column not in session_columns:
                connection.execute(f"ALTER TABLE api_sessions ADD COLUMN {column} {declaration}")
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


with auth_db() as auth_connection:
    AUTH_SESSIONS.update(auth_connection.execute(
        "SELECT token_hash, username FROM api_sessions WHERE session_type = 'pc'"
    ).fetchall())
    AUTH_SESSION_TYPES.update(auth_connection.execute(
        "SELECT token_hash, session_type FROM api_sessions WHERE session_type = 'pc'"
    ).fetchall())


def password_digest(password: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PASSWORD_HASH_ROUNDS)


EMAIL_PATTERN = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
RECOVERY_TOKEN_TTL = 30 * 60


def normalize_email(value: str) -> str:
    email = value.strip().casefold()
    if len(email) > 254 or not EMAIL_PATTERN.fullmatch(email):
        raise HTTPException(status_code=422, detail="Enter a valid email address")
    return email


def send_account_email(recipient: str, subject: str, body: str) -> None:
    if not EMAIL_RECOVERY_CONFIGURED:
        raise HTTPException(status_code=503, detail="Email recovery is not configured on this PulseDeck host")
    message = EmailMessage()
    message["From"] = SMTP_FROM
    message["To"] = recipient
    message["Subject"] = subject
    message.set_content(body)
    try:
        if SMTP_USE_SSL:
            with smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, timeout=15) as server:
                if SMTP_USERNAME:
                    server.login(SMTP_USERNAME, SMTP_PASSWORD)
                server.send_message(message)
        else:
            with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15) as server:
                server.ehlo()
                if SMTP_STARTTLS:
                    server.starttls()
                    server.ehlo()
                if SMTP_USERNAME:
                    server.login(SMTP_USERNAME, SMTP_PASSWORD)
                server.send_message(message)
    except Exception as error:
        print(f"PulseDeck email delivery failed: {type(error).__name__}")
        raise HTTPException(status_code=503, detail="PulseDeck could not send email. Check its SMTP settings.") from error


def create_recovery_token(connection, account_id: int, purpose: str, email: str | None = None) -> str:
    token = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    now = time.time()
    connection.execute(
        "INSERT INTO account_recovery_tokens (token_hash, account_id, purpose, email, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
        (token_hash, account_id, purpose, email, now, now + RECOVERY_TOKEN_TTL),
    )
    return token


def account_link_base(request: Request) -> str:
    if FRONTEND_PUBLIC_URL:
        return FRONTEND_PUBLIC_URL
    base_url = str(request.base_url).rstrip("/")
    parsed = urllib.parse.urlsplit(base_url)
    if parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
        return base_url
    local_addresses = set()
    for interface_addresses in psutil.net_if_addrs().values():
        for address in interface_addresses:
            if address.family != socket.AF_INET:
                continue
            try:
                candidate = ipaddress.ip_address(address.address)
            except ValueError:
                continue
            if candidate.is_private and not candidate.is_loopback and not candidate.is_link_local:
                local_addresses.add(str(candidate))
    if not local_addresses:
        return base_url
    port = f":{parsed.port}" if parsed.port else ""
    return f"{parsed.scheme}://{sorted(local_addresses)[0]}{port}"


def issue_session(
    username: str,
    *,
    persistent: bool = True,
    session_type: str = "pc",
    device_id: str | None = None,
    device_name: str | None = None,
) -> str:
    token = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    with AUTH_LOCK:
        if persistent:
            with auth_db() as connection:
                connection.execute(
                    "INSERT INTO api_sessions (token_hash, username, created_at, session_type, device_id, device_name, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (token_hash, username, time.time(), session_type, device_id, device_name, time.time() if session_type == "phone" else None),
                )
        AUTH_SESSIONS[token_hash] = username
        AUTH_SESSION_TYPES[token_hash] = session_type
    return token



# The Flutter companion serves its bundled dashboard from this loopback
# origin. Keep it allowed even when a deployment supplies public frontend
# origins; native phone sign-in bypasses CORS, but dashboard API calls do not.
ALLOWED_ORIGINS = list(dict.fromkeys([
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://tauri.localhost",
    *(
        origin.strip()
        for origin in os.getenv("PULSEDECK_ALLOWED_ORIGINS", "").split(",")
        if origin.strip()
    ),
]))

app = FastAPI(title="PulseDeck Host Server")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Content-Type", "X-API-Token"],
)

_mdns = None
_mdns_service = None


@app.on_event("startup")
def advertise_pulsedeck_service():
    """Advertise the host on the local network so phones can find it without a scan."""
    global _mdns, _mdns_service
    if _mdns is not None:
        return
    addresses = []
    for interface_addresses in psutil.net_if_addrs().values():
        for address in interface_addresses:
            if address.family != socket.AF_INET:
                continue
            try:
                local = ipaddress.ip_address(address.address)
            except ValueError:
                continue
            if local.is_private and not local.is_loopback and not local.is_link_local:
                addresses.append(socket.inet_aton(address.address))
    if not addresses:
        return
    service_type = "_pulsedeck._tcp.local."
    service_name = f"PulseDeck-{SERVER_INSTANCE_ID[:10]}.{service_type}"
    _mdns_service = ServiceInfo(
        service_type,
        service_name,
        addresses=list(dict.fromkeys(addresses)),
        port=int(os.getenv("PHONE_API_PORT", "8002")),
        properties={
            "instance": SERVER_INSTANCE_ID.encode("ascii"),
            "scheme": b"https",
            "fingerprint": PHONE_TLS_FINGERPRINT.encode("ascii"),
        },
        server=f"{socket.gethostname()}.local.",
    )
    try:
        _mdns = Zeroconf(ip_version=IPVersion.V4Only)
        _mdns.register_service(_mdns_service)
    except Exception:
        if _mdns:
            _mdns.close()
        _mdns = None
        _mdns_service = None


@app.on_event("shutdown")
def stop_pulsedeck_advertisement():
    global _mdns, _mdns_service
    if _mdns:
        try:
            if _mdns_service:
                _mdns.unregister_service(_mdns_service)
        finally:
            _mdns.close()
    _mdns = None
    _mdns_service = None

BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIR = os.path.abspath(os.getenv(
    "PULSEDECK_FRONTEND_DIR",
    os.path.join(BACKEND_DIR, "..", "frontend", "dist"),
))
FRONTEND_ASSETS_DIR = os.path.join(FRONTEND_DIR, "assets")
if os.path.isdir(FRONTEND_ASSETS_DIR):
    app.mount("/assets", StaticFiles(directory=FRONTEND_ASSETS_DIR), name="frontend-assets")


def request_is_from_host(request: Request) -> bool:
    if not request.client:
        return False
    try:
        peer = ipaddress.ip_address(request.client.host.split("%", 1)[0])
    except ValueError:
        return False
    if peer.is_loopback:
        return True
    if isinstance(peer, ipaddress.IPv6Address) and peer.ipv4_mapped:
        peer = peer.ipv4_mapped
    for interface_addresses in psutil.net_if_addrs().values():
        for address in interface_addresses:
            if address.family not in (socket.AF_INET, socket.AF_INET6):
                continue
            try:
                local = ipaddress.ip_address(address.address.split("%", 1)[0])
            except ValueError:
                continue
            if isinstance(local, ipaddress.IPv6Address) and local.ipv4_mapped:
                local = local.ipv4_mapped
            if peer == local:
                return True
    return False


def _enforce_phone_api_scope(token_hash: str, request: Request):
    if AUTH_SESSION_TYPES.get(token_hash) != "phone":
        return
    route = (request.method.upper(), request.url.path)
    allowed = {
        ("GET", "/api/status"), ("GET", "/api/stream"),
        ("GET", "/api/phone-dashboard"), ("GET", "/api/apps"),
        ("GET", "/api/integrations/obs/status"),
        ("GET", "/api/integrations/home-assistant/status"),
        ("GET", "/api/integrations/mqtt/status"),
        ("GET", "/api/custom-actions"),
        ("GET", "/api/integrations/discord/status"),
        ("GET", "/api/spotify/status"),
        ("GET", "/api/sports/football/teams"), ("GET", "/api/sports/football/score"),
        ("GET", "/api/sports/cricket/score"),
        ("POST", "/api/auth/logout"), ("POST", "/api/phones/presence"),
        ("POST", "/api/phones/wallpaper"), ("POST", "/api/media"),
        ("POST", "/api/volume"), ("POST", "/api/hotkey"),
        ("POST", "/api/apps/open"),
        ("POST", "/api/integrations/obs/action"),
        ("POST", "/api/integrations/home-assistant/action"),
        ("POST", "/api/integrations/mqtt/action"),
        ("POST", "/api/custom-actions/run"),
        ("POST", "/api/integrations/discord/action"),
    }
    if route not in allowed:
        raise HTTPException(status_code=403, detail="This phone session cannot access that PC endpoint")


def require_token(request: Request, x_api_token: str | None = Header(default=None)):
    if x_api_token:
        token_hash = hashlib.sha256(x_api_token.encode("utf-8")).hexdigest()
        with AUTH_LOCK:
            username = AUTH_SESSIONS.get(token_hash)
            if username:
                request.state.session_type = AUTH_SESSION_TYPES.get(token_hash)
                _enforce_phone_api_scope(token_hash, request)
                return username
        with AUTH_LOCK, auth_db() as connection:
            row = connection.execute(
                "SELECT username, session_type FROM api_sessions WHERE token_hash = ?",
                (token_hash,),
            ).fetchone()
            if row and row[1] in {"pc", "phone"}:
                AUTH_SESSIONS[token_hash] = row[0]
                AUTH_SESSION_TYPES[token_hash] = row[1]
                request.state.session_type = row[1]
                _enforce_phone_api_scope(token_hash, request)
                return row[0]
            if row and row[1] == "legacy" and request_is_from_host(request):
                connection.execute(
                    "UPDATE api_sessions SET session_type = 'pc' WHERE token_hash = ?",
                    (token_hash,),
                )
                AUTH_SESSIONS[token_hash] = row[0]
                AUTH_SESSION_TYPES[token_hash] = "pc"
                request.state.session_type = "pc"
                return row[0]
        if API_TOKEN and hmac.compare_digest(x_api_token, API_TOKEN):
            request.state.session_type = "legacy"
            return "legacy"
    raise HTTPException(status_code=401, detail="Sign in to control this PC")


def require_pc_session(request: Request, x_api_token: str | None = Header(default=None)):
    username = require_token(request, x_api_token)
    if x_api_token:
        token_hash = hashlib.sha256(x_api_token.encode("utf-8")).hexdigest()
        if AUTH_SESSION_TYPES.get(token_hash) == "phone":
            raise HTTPException(status_code=403, detail="Only the PC can manage paired phones")
    return username


def _read_phone_dashboard_settings_locked():
    try:
        with open(PHONE_DASHBOARD_SETTINGS_PATH, "r", encoding="utf-8") as settings_file:
            stored = json.load(settings_file)
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return {"layouts": {}, "launcher_apps": {}, "workspaces": []}
    if not isinstance(stored, dict):
        return {"layouts": {}, "launcher_apps": {}, "workspaces": []}
    return {
        "layouts": stored.get("layouts", {}) if isinstance(stored.get("layouts", {}), dict) else {},
        "launcher_apps": stored.get("launcher_apps", {}) if isinstance(stored.get("launcher_apps", {}), dict) else {},
        "workspaces": stored.get("workspaces", []) if isinstance(stored.get("workspaces", []), list) else [],
    }


def read_phone_dashboard_settings():
    with PHONE_DASHBOARD_SETTINGS_LOCK:
        return _read_phone_dashboard_settings_locked()


def read_phone_dashboard_settings_snapshot():
    with PHONE_DASHBOARD_SETTINGS_LOCK:
        settings = _read_phone_dashboard_settings_locked()
        revision = {
            "instance_id": SERVER_INSTANCE_ID,
            "generation": SERVER_INSTANCE_STARTED_AT,
            "revision": PHONE_DASHBOARD_SETTINGS_REVISION,
        }
    return settings, revision


def _phone_workspace_launcher_app_ids(workspace: str):
    launcher_apps = read_phone_dashboard_settings()["launcher_apps"]
    selected = launcher_apps.get(workspace)
    if selected is None:
        return set(PHONE_DASHBOARD_DEFAULT_LAUNCHER_APPS)
    if not isinstance(selected, list):
        return set()
    return {app_id for app_id in selected if isinstance(app_id, str)}


def normalize_phone_dashboard_settings(payload: PhoneDashboardSettings):
    if len(payload.layouts) > 32 or len(payload.launcher_apps) > 32 or len(payload.workspaces) > 32:
        raise HTTPException(status_code=422, detail="Too many phone dashboard workspaces")

    normalized_layouts = {}
    for profile, layout in payload.layouts.items():
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", profile):
            raise HTTPException(status_code=422, detail="Invalid phone dashboard workspace")
        order = layout.get("order", PHONE_DASHBOARD_DEFAULT_ORDER)
        visible = layout.get("visible", PHONE_DASHBOARD_DEFAULT_ORDER)
        if not isinstance(order, list) or not isinstance(visible, list):
            raise HTTPException(status_code=422, detail="Phone dashboard card settings must be lists")
        if len(order) > len(PHONE_DASHBOARD_SECTIONS) or len(visible) < 1 or len(visible) > len(PHONE_DASHBOARD_SECTIONS):
            raise HTTPException(status_code=422, detail=f"Choose between one and {len(PHONE_DASHBOARD_SECTIONS)} phone dashboard cards")
        if any(not isinstance(section, str) or section not in PHONE_DASHBOARD_SECTIONS for section in order + visible):
            raise HTTPException(status_code=422, detail="Unknown phone dashboard card")
        clean_order = list(dict.fromkeys(order))
        clean_order.extend(section for section in PHONE_DASHBOARD_DEFAULT_ORDER if section not in clean_order)
        clean_visible = list(dict.fromkeys(visible))
        if any(section not in clean_order for section in clean_visible):
            raise HTTPException(status_code=422, detail="Visible cards must be in the phone dashboard order")
        normalized = {"order": clean_order, "visible": clean_visible}
        pages = layout.get("pages", [])
        if not isinstance(pages, list) or len(pages) > 48:
            raise HTTPException(status_code=422, detail="A workspace can have at most 48 phone pages")
        clean_pages = []
        seen_page_ids = set()
        for page in pages:
            if not isinstance(page, dict):
                raise HTTPException(status_code=422, detail="Phone dashboard pages must be objects")
            page_id = page.get("id", "")
            name = page.get("name", "")
            page_order = page.get("landscape_order", page.get("portrait_order", page.get("order", PHONE_DASHBOARD_DEFAULT_ORDER)))
            page_visible = page.get("visible", PHONE_DASHBOARD_DEFAULT_ORDER)
            if not isinstance(page_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", page_id) or page_id in seen_page_ids:
                raise HTTPException(status_code=422, detail="Invalid or duplicate phone page ID")
            if not isinstance(name, str) or not name.strip() or len(name) > 32:
                raise HTTPException(status_code=422, detail="Phone page names must be between one and 32 characters")
            shown = page.get("shown", True)
            if not isinstance(shown, bool):
                raise HTTPException(status_code=422, detail="Phone page visibility must be boolean")
            if not isinstance(page_order, list) or not isinstance(page_visible, list) or not 1 <= len(page_visible) <= len(PHONE_DASHBOARD_SECTIONS):
                raise HTTPException(status_code=422, detail="Choose at least one phone widget per page")
            if any(not isinstance(section, str) or section not in PHONE_DASHBOARD_SECTIONS for section in page_order + page_visible):
                raise HTTPException(status_code=422, detail="Unknown phone dashboard widget")
            normalized_order = list(dict.fromkeys(page_order))
            normalized_order.extend(section for section in PHONE_DASHBOARD_DEFAULT_ORDER if section not in normalized_order)
            normalized_visible = list(dict.fromkeys(page_visible))
            if any(section not in normalized_order for section in normalized_visible):
                raise HTTPException(status_code=422, detail="Visible widgets must be in the page order")
            def normalize_orientation_order(key):
                value = page.get(key, page_order)
                if not isinstance(value, list) or any(not isinstance(section, str) or section not in PHONE_DASHBOARD_SECTIONS for section in value):
                    raise HTTPException(status_code=422, detail="Invalid landscape widget order")
                clean = list(dict.fromkeys(value))
                clean.extend(section for section in PHONE_DASHBOARD_DEFAULT_ORDER if section not in clean)
                if any(section not in clean for section in normalized_visible):
                    raise HTTPException(status_code=422, detail="Visible widgets must appear in both orientations")
                return clean
            landscape_order = normalize_orientation_order("landscape_order")
            placements = page.get("placements", {})
            if not isinstance(placements, dict) or len(placements) > len(PHONE_DASHBOARD_SECTIONS):
                raise HTTPException(status_code=422, detail="Invalid phone widget placement settings")
            clean_placements = {}
            for widget_id, size in placements.items():
                if widget_id not in PHONE_DASHBOARD_SECTIONS or not isinstance(size, dict):
                    raise HTTPException(status_code=422, detail="Unknown phone widget placement")
                width, height = size.get("w", 12), size.get("h", 8)
                has_position = "x" in size or "y" in size
                if not isinstance(width, int) or isinstance(width, bool) or not isinstance(height, int) or isinstance(height, bool):
                    raise HTTPException(status_code=422, detail="Phone widget sizes are outside the supported range")
                if width in (6, 12) and 3 <= height <= 18 and height > PHONE_DASHBOARD_GRID_ROWS:
                    legacy_default = PHONE_DASHBOARD_WIDGET_LEGACY_DEFAULTS.get(widget_id, (12, 8))
                    if not has_position and (width, height) == legacy_default:
                        width, height = PHONE_DASHBOARD_WIDGET_DEFAULTS.get(widget_id, (6, 2))
                    else:
                        height = min(PHONE_DASHBOARD_GRID_ROWS, max(1, (height + 2) // 3))
                if not 3 <= width <= PHONE_DASHBOARD_GRID_COLUMNS or not 1 <= height <= PHONE_DASHBOARD_GRID_ROWS:
                    raise HTTPException(status_code=422, detail="Phone widget sizes are outside the supported range")
                x, y = size.get("x"), size.get("y")
                if has_position and (not isinstance(x, int) or isinstance(x, bool) or not isinstance(y, int) or isinstance(y, bool) or x < 0 or y < 0 or x + width > PHONE_DASHBOARD_GRID_COLUMNS or y + height > PHONE_DASHBOARD_GRID_ROWS):
                    raise HTTPException(status_code=422, detail="Phone widget position is outside the 12 by 6 layout")
                allow_control = size.get("allow_control", False)
                if not isinstance(allow_control, bool):
                    raise HTTPException(status_code=422, detail="Phone widget permissions must be boolean")
                clean_placements[widget_id] = {"w": width, "h": height, **({"x": x, "y": y} if has_position else {}), "allow_control": allow_control}
            def normalize_orientation_placements(key):
                value = page.get(key, page.get("portrait_placements", {}) if key == "landscape_placements" else {})
                if not isinstance(value, dict) or len(value) > len(PHONE_DASHBOARD_SECTIONS):
                    raise HTTPException(status_code=422, detail="Invalid orientation-specific widget placements")
                clean = {}
                for widget_id, size in value.items():
                    if widget_id not in PHONE_DASHBOARD_SECTIONS or not isinstance(size, dict):
                        raise HTTPException(status_code=422, detail="Unknown orientation-specific widget placement")
                    legacy = clean_placements.get(widget_id, {})
                    width = size.get("w", legacy.get("w", 12))
                    height = size.get("h", legacy.get("h", 8))
                    has_position = "x" in size or "y" in size
                    if not isinstance(width, int) or isinstance(width, bool) or not isinstance(height, int) or isinstance(height, bool):
                        raise HTTPException(status_code=422, detail="Orientation-specific widget size is outside the supported range")
                    if width in (6, 12) and 3 <= height <= 18 and height > PHONE_DASHBOARD_GRID_ROWS:
                        legacy_default = PHONE_DASHBOARD_WIDGET_LEGACY_DEFAULTS.get(widget_id, (12, 8))
                        if not has_position and (width, height) == legacy_default:
                            width, height = PHONE_DASHBOARD_WIDGET_DEFAULTS.get(widget_id, (6, 2))
                        else:
                            height = min(PHONE_DASHBOARD_GRID_ROWS, max(1, (height + 2) // 3))
                    if not 3 <= width <= PHONE_DASHBOARD_GRID_COLUMNS or not 1 <= height <= PHONE_DASHBOARD_GRID_ROWS:
                        raise HTTPException(status_code=422, detail="Orientation-specific widget size is outside the supported range")
                    x, y = size.get("x", legacy.get("x")), size.get("y", legacy.get("y"))
                    if has_position or x is not None or y is not None:
                        if not isinstance(x, int) or isinstance(x, bool) or not isinstance(y, int) or isinstance(y, bool) or x < 0 or y < 0 or x + width > PHONE_DASHBOARD_GRID_COLUMNS or y + height > PHONE_DASHBOARD_GRID_ROWS:
                            raise HTTPException(status_code=422, detail="Orientation-specific phone widget position is outside the 12 by 6 layout")
                        clean[widget_id] = {"w": width, "h": height, "x": x, "y": y}
                    else:
                        clean[widget_id] = {"w": width, "h": height}
                return clean
            landscape_placements = normalize_orientation_placements("landscape_placements")
            seen_page_ids.add(page_id)
            clean_pages.append({"id": page_id, "name": name.strip(), "shown": shown, "order": landscape_order, "landscape_order": landscape_order, "visible": normalized_visible, "placements": clean_placements, "landscape_placements": landscape_placements})
        if clean_pages:
            normalized["pages"] = clean_pages
            normalized["active_page"] = layout.get("active_page", clean_pages[0]["id"])
            if normalized["active_page"] not in seen_page_ids:
                normalized["active_page"] = clean_pages[0]["id"]
            shown_page_ids = [page["id"] for page in clean_pages if page["shown"]]
            normalized["home_page"] = layout.get("home_page", shown_page_ids[0] if shown_page_ids else clean_pages[0]["id"])
            if normalized["home_page"] not in shown_page_ids:
                normalized["home_page"] = shown_page_ids[0] if shown_page_ids else clean_pages[0]["id"]
            if normalized["active_page"] not in shown_page_ids:
                normalized["active_page"] = normalized["home_page"]
            return_home_after = layout.get("return_home_after_seconds", 0)
            if type(return_home_after) is not int or return_home_after not in (0, 30, 60, 90, 120, 300):
                raise HTTPException(status_code=422, detail="Phone page auto-return time is invalid")
            normalized["return_home_after_seconds"] = return_home_after
        normalized_layouts[profile] = normalized

    normalized_launcher_apps = {}
    for profile, apps in payload.launcher_apps.items():
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", profile):
            raise HTTPException(status_code=422, detail="Invalid phone dashboard workspace")
        if len(apps) > 250 or any(not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", app_id) for app_id in apps):
            raise HTTPException(status_code=422, detail="Invalid phone dashboard app list")
        normalized_launcher_apps[profile] = list(dict.fromkeys(apps))

    normalized_workspaces = []
    seen_workspace_ids = set()
    for workspace in payload.workspaces:
        if not isinstance(workspace, dict):
            raise HTTPException(status_code=422, detail="Workspace definitions must be objects")
        workspace_id = workspace.get("id")
        label = workspace.get("label")
        app = workspace.get("app", "")
        match_apps = workspace.get("matchApps", [])
        macros = workspace.get("macros", [])
        if not isinstance(workspace_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", workspace_id) or workspace_id in seen_workspace_ids:
            raise HTTPException(status_code=422, detail="Invalid or duplicate workspace ID")
        if not isinstance(label, str) or not label.strip() or len(label) > 32:
            raise HTTPException(status_code=422, detail="Workspace names must be between one and 32 characters")
        if not isinstance(app, str) or len(app) > 128:
            raise HTTPException(status_code=422, detail="Workspace app names must be at most 128 characters")
        if not isinstance(match_apps, list) or len(match_apps) > 32 or any(not isinstance(name, str) or not name.strip() or len(name) > 128 for name in match_apps):
            raise HTTPException(status_code=422, detail="Workspace app matches must be a list of executable names")
        if not isinstance(macros, list) or len(macros) > 64:
            raise HTTPException(status_code=422, detail="Workspace shortcuts must be a list")
        clean_macros = []
        seen_macro_ids = set()
        for macro in macros:
            if not isinstance(macro, dict):
                raise HTTPException(status_code=422, detail="Workspace shortcuts must be objects")
            macro_id = macro.get("id")
            macro_label = macro.get("label")
            sub = macro.get("sub", "")
            shortcut = macro.get("shortcut", "")
            color = macro.get("color", "")
            background = macro.get("bg", "")
            if not isinstance(macro_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", macro_id) or macro_id in seen_macro_ids:
                raise HTTPException(status_code=422, detail="Invalid or duplicate workspace shortcut ID")
            if not isinstance(macro_label, str) or not macro_label.strip() or len(macro_label) > 48:
                raise HTTPException(status_code=422, detail="Workspace shortcut labels must be between one and 48 characters")
            if not isinstance(sub, str) or len(sub) > 80 or not isinstance(shortcut, str) or len(shortcut) > 256:
                raise HTTPException(status_code=422, detail="Workspace shortcut text is too long")
            if not isinstance(color, str) or len(color) > 256 or not isinstance(background, str) or len(background) > 256:
                raise HTTPException(status_code=422, detail="Workspace shortcut styles are invalid")
            seen_macro_ids.add(macro_id)
            clean_macros.append({"id": macro_id, "label": macro_label.strip(), "sub": sub, "shortcut": shortcut, "color": color, "bg": background})
        seen_workspace_ids.add(workspace_id)
        normalized_workspaces.append({
            "id": workspace_id,
            "label": label.strip(),
            "app": app.strip(),
            "matchApps": list(dict.fromkeys(name.strip() for name in match_apps)),
            "macros": clean_macros,
        })

    return {"layouts": normalized_layouts, "launcher_apps": normalized_launcher_apps, "workspaces": normalized_workspaces}


def read_obs_integration_settings():
    try:
        with OBS_SETTINGS_LOCK, open(OBS_SETTINGS_PATH, "r", encoding="utf-8") as settings_file:
            stored = json.load(settings_file)
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return {"enabled": False, "host": "127.0.0.1", "port": 4455, "password": ""}
    encrypted = stored.get("password_protected", "") if isinstance(stored, dict) else ""
    password = ""
    if encrypted:
        try:
            protected = base64.b64decode(encrypted, validate=True)
            password = unprotect_windows_data(protected).decode("utf-8")
        except Exception:
            password = ""
    host = stored.get("host", "127.0.0.1") if isinstance(stored, dict) else "127.0.0.1"
    port = stored.get("port", 4455) if isinstance(stored, dict) else 4455
    return {
        "enabled": bool(stored.get("enabled", False)) if isinstance(stored, dict) else False,
        "host": host if host in {"127.0.0.1", "localhost", "::1"} else "127.0.0.1",
        "port": port if isinstance(port, int) and 1 <= port <= 65535 else 4455,
        "password": password,
    }


def write_obs_integration_settings(payload: ObsConfigPayload):
    current = read_obs_integration_settings()
    password = payload.password if payload.password else current["password"]
    protected = protect_windows_data(password.encode("utf-8"), "PulseDeck OBS password") if password else b""
    settings = {
        "enabled": payload.enabled,
        "host": payload.host,
        "port": payload.port,
        "password_protected": base64.b64encode(protected).decode("ascii"),
    }
    temporary_path = OBS_SETTINGS_PATH + ".tmp"
    with OBS_SETTINGS_LOCK:
        with open(temporary_path, "w", encoding="utf-8") as settings_file:
            json.dump(settings, settings_file, ensure_ascii=False, indent=2)
        os.replace(temporary_path, OBS_SETTINGS_PATH)


def _phone_has_obs_control_permission(workspace: str, page_id: str):
    return _phone_has_widget_control_permission("obs", workspace, page_id)


def _phone_has_widget_control_permission(widget_id: str, workspace: str, page_id: str):
    settings = read_phone_dashboard_settings()
    layout = settings.get("layouts", {}).get(workspace, {})
    page = next((page for page in layout.get("pages", []) if page.get("id") == page_id), None)
    return bool(page and widget_id in page.get("visible", []) and page.get("placements", {}).get(widget_id, {}).get("allow_control") is True)


def _obs_request_batch(settings, requests):
    if not settings["enabled"]:
        raise RuntimeError("OBS integration is disabled")
    uri = f"ws://{settings['host']}:{settings['port']}"
    with websocket_connect(uri, open_timeout=2, close_timeout=1, max_size=1_048_576, subprotocols=["obswebsocket.json"], proxy=None) as websocket:
        hello = json.loads(websocket.recv(timeout=3))
        if hello.get("op") != 0:
            raise RuntimeError("OBS returned an invalid WebSocket greeting")
        hello_data = hello.get("d", {})
        identify = {"rpcVersion": hello_data.get("rpcVersion", 1), "eventSubscriptions": 0}
        challenge = hello_data.get("authentication")
        if challenge:
            password = settings["password"]
            if not password:
                raise RuntimeError("Set the OBS WebSocket password in PulseDeck settings")
            secret = base64.b64encode(hashlib.sha256((password + challenge["salt"]).encode("utf-8")).digest()).decode("ascii")
            identify["authentication"] = base64.b64encode(hashlib.sha256((secret + challenge["challenge"]).encode("utf-8")).digest()).decode("ascii")
        websocket.send(json.dumps({"op": 1, "d": identify}))
        identified = json.loads(websocket.recv(timeout=3))
        if identified.get("op") != 2:
            raise RuntimeError("OBS rejected the connection or password")
        results = []
        for request_type, request_data in requests:
            request_id = uuid.uuid4().hex
            websocket.send(json.dumps({"op": 6, "d": {"requestType": request_type, "requestId": request_id, "requestData": request_data or {}}}))
            while True:
                response = json.loads(websocket.recv(timeout=3))
                if response.get("op") != 7 or response.get("d", {}).get("requestId") != request_id:
                    continue
                data = response["d"]
                status = data.get("requestStatus", {})
                if not status.get("result"):
                    raise RuntimeError(status.get("comment") or "OBS could not complete the request")
                results.append(data.get("responseData", {}))
                break
        return results


def _collect_obs_status():
    settings = read_obs_integration_settings()
    if not settings["enabled"]:
        return {"enabled": False, "configured": bool(settings["password"]), "connected": False, "message": "OBS integration is disabled", "scenes": []}
    try:
        version, scene_list, stream, recording = _obs_request_batch(settings, [
            ("GetVersion", {}), ("GetSceneList", {}), ("GetStreamStatus", {}), ("GetRecordStatus", {}),
        ])
        return {
            "enabled": True, "configured": True, "connected": True, "message": "Connected",
            "obs_version": version.get("obsVersion", ""),
            "scenes": [{"name": item.get("sceneName", ""), "current": item.get("sceneName") == scene_list.get("currentProgramSceneName")} for item in scene_list.get("scenes", []) if item.get("sceneName")],
            "streaming": bool(stream.get("outputActive")),
            "recording": bool(recording.get("outputActive")),
        }
    except Exception:
        return {"enabled": True, "configured": bool(settings["password"]), "connected": False, "message": "Could not connect to OBS. Check that its WebSocket server is enabled and the password matches.", "scenes": []}


def _publish_obs_status(status):
    with OBS_STATUS_LOCK:
        OBS_STATUS_CACHE.update(updated_at=time.monotonic(), data=copy.deepcopy(status))


def _refresh_obs_status_in_background():
    try:
        _publish_obs_status(_collect_obs_status())
    except Exception as error:
        print(f"PulseDeck OBS status refresh failed: {error}")
    finally:
        OBS_STATUS_REFRESH_LOCK.release()


def _read_obs_status(force=False):
    if force:
        OBS_STATUS_REFRESH_LOCK.acquire()
        try:
            status = _collect_obs_status()
            _publish_obs_status(status)
            return status
        finally:
            OBS_STATUS_REFRESH_LOCK.release()

    now = time.monotonic()
    with OBS_STATUS_LOCK:
        cached = OBS_STATUS_CACHE["data"]
        if cached is not None and now - OBS_STATUS_CACHE["updated_at"] < OBS_STATUS_CACHE_SECONDS:
            return copy.deepcopy(cached)
        stale = copy.deepcopy(cached) if cached is not None else {
            "enabled": False, "configured": False, "connected": False,
            "message": "Checking OBS connection", "scenes": [],
        }

    if OBS_STATUS_REFRESH_LOCK.acquire(blocking=False):
        try:
            threading.Thread(
                target=_refresh_obs_status_in_background,
                name="pulsedeck-obs-status-refresh",
                daemon=True,
            ).start()
        except RuntimeError:
            OBS_STATUS_REFRESH_LOCK.release()
    return stale


@app.get("/api/integrations/obs/config", dependencies=[Depends(require_pc_session)])
def get_obs_integration_config():
    settings = read_obs_integration_settings()
    return {"enabled": settings["enabled"], "host": settings["host"], "port": settings["port"], "configured": bool(settings["password"])}


@app.put("/api/integrations/obs/config", dependencies=[Depends(require_pc_session)])
def set_obs_integration_config(payload: ObsConfigPayload):
    write_obs_integration_settings(payload)
    return _read_obs_status(force=True)


@app.get("/api/integrations/obs/status", dependencies=[Depends(require_token)])
def get_obs_integration_status():
    return _read_obs_status()


@app.post("/api/integrations/obs/action", dependencies=[Depends(require_token)])
def run_obs_integration_action(payload: ObsActionPayload, request: Request, username: str = Depends(require_token)):
    token = request.headers.get("X-API-Token", "")
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest() if token else ""
    if AUTH_SESSION_TYPES.get(token_hash) == "phone" and not _phone_has_obs_control_permission(payload.workspace, payload.page_id):
        raise HTTPException(status_code=403, detail="Enable OBS controls for this phone widget in the PC editor first")
    request_map = {
        "stream_start": ("StartStream", {}), "stream_stop": ("StopStream", {}),
        "record_start": ("StartRecord", {}), "record_stop": ("StopRecord", {}),
    }
    if payload.action == "scene":
        scene_name = payload.scene.strip()
        status = _read_obs_status(force=True)
        if not status["connected"] or scene_name not in {scene["name"] for scene in status["scenes"]}:
            raise HTTPException(status_code=422, detail="Choose a scene from the connected OBS scene list")
        request_item = ("SetCurrentProgramScene", {"sceneName": scene_name})
    else:
        request_item = request_map[payload.action]
    try:
        _obs_request_batch(read_obs_integration_settings(), [request_item])
        return _read_obs_status(force=True)
    except Exception as error:
        raise HTTPException(status_code=503, detail=str(error)[:200]) from error


def _read_home_assistant_settings():
    try:
        with HOME_ASSISTANT_SETTINGS_LOCK, open(HOME_ASSISTANT_SETTINGS_PATH, "r", encoding="utf-8") as settings_file:
            stored = json.load(settings_file)
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return {"enabled": False, "base_url": "", "token": "", "entities": []}
    if not isinstance(stored, dict):
        return {"enabled": False, "base_url": "", "token": "", "entities": []}
    token = ""
    try:
        encrypted = base64.b64decode(stored.get("token_protected", ""), validate=True)
        if encrypted:
            token = unprotect_windows_data(encrypted).decode("utf-8")
    except Exception:
        pass
    entities = stored.get("entities", [])
    if not isinstance(entities, list):
        entities = []
    entities = list(dict.fromkeys(item for item in entities if isinstance(item, str) and re.fullmatch(r"(?:light|switch|input_boolean|script|scene)\.[a-z0-9_]+", item)))[:24]
    return {
        "enabled": bool(stored.get("enabled", False)),
        "base_url": stored.get("base_url", "") if isinstance(stored.get("base_url", ""), str) else "",
        "token": token,
        "entities": entities,
    }


def _validate_home_assistant_url(base_url: str):
    try:
        parsed = urllib.parse.urlsplit(base_url.strip().rstrip("/"))
        port = parsed.port
    except ValueError as error:
        raise HTTPException(status_code=422, detail="Home Assistant address is invalid") from error
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in {"", "/"}:
        raise HTTPException(status_code=422, detail="Use an HTTP or HTTPS Home Assistant address without a path")
    if port is not None and not 1 <= port <= 65535:
        raise HTTPException(status_code=422, detail="Home Assistant port is invalid")
    if parsed.scheme == "http":
        try:
            resolved = {ipaddress.ip_address(item[4][0].split("%", 1)[0]) for item in socket.getaddrinfo(parsed.hostname, port or 80, type=socket.SOCK_STREAM)}
        except OSError as error:
            raise HTTPException(status_code=422, detail="Home Assistant address did not resolve on the local network") from error
        if not resolved or any(not (address.is_private or address.is_loopback or address.is_link_local) for address in resolved):
            raise HTTPException(status_code=422, detail="Use HTTPS when Home Assistant is outside the local network")
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, "", "", ""))


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, file_pointer, code, message, headers, new_url):
        return None


def _home_assistant_request(settings, path: str, method="GET", body=None):
    if not settings["enabled"] or not settings["token"] or not settings["base_url"]:
        raise RuntimeError("Configure and enable Home Assistant in the PC editor")
    base_url = _validate_home_assistant_url(settings["base_url"])
    url = base_url.rstrip("/") + path
    payload = json.dumps(body).encode("utf-8") if body is not None else None
    request = urllib.request.Request(url, data=payload, method=method, headers={
        "Authorization": f"Bearer {settings['token']}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    })
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirectHandler())
        with opener.open(request, timeout=2.5) as response:
            data = response.read(2_000_000)
            return json.loads(data.decode("utf-8")) if data else {}
    except urllib.error.HTTPError as error:
        if error.code in {301, 302, 303, 307, 308}:
            raise RuntimeError("Home Assistant redirected the request; use its final address") from error
        if error.code in {401, 403}:
            raise RuntimeError("Home Assistant rejected the access token") from error
        raise RuntimeError(f"Home Assistant returned HTTP {error.code}") from error


def _write_home_assistant_settings(payload: HomeAssistantConfigPayload):
    base_url = _validate_home_assistant_url(payload.base_url) if payload.base_url.strip() else ""
    current = _read_home_assistant_settings()
    token = payload.token or current["token"]
    if any(not isinstance(item, str) or not re.fullmatch(r"(?:light|switch|input_boolean|script|scene)\.[a-z0-9_]+", item.strip()) for item in payload.entities):
        raise HTTPException(status_code=422, detail="Use Home Assistant entity IDs such as light.desk_lamp")
    entities = list(dict.fromkeys(item.strip() for item in payload.entities))
    if len(entities) > 24:
        raise HTTPException(status_code=422, detail="Choose no more than 24 Home Assistant entities")
    protected = protect_windows_data(token.encode("utf-8"), "PulseDeck Home Assistant token") if token else b""
    settings = {"enabled": payload.enabled, "base_url": base_url, "token_protected": base64.b64encode(protected).decode("ascii"), "entities": entities}
    temporary_path = HOME_ASSISTANT_SETTINGS_PATH + ".tmp"
    with HOME_ASSISTANT_SETTINGS_LOCK:
        with open(temporary_path, "w", encoding="utf-8") as settings_file:
            json.dump(settings, settings_file, ensure_ascii=False, indent=2)
        os.replace(temporary_path, HOME_ASSISTANT_SETTINGS_PATH)
    with HOME_ASSISTANT_STATUS_LOCK:
        HOME_ASSISTANT_STATUS_CACHE.update(updated_at=0.0, data=None)


def _home_assistant_status_placeholder(settings=None):
    settings = settings or _read_home_assistant_settings()
    result = {"enabled": settings["enabled"], "configured": bool(settings["base_url"] and settings["token"]), "connected": False, "message": "Home Assistant is not configured", "entities": []}
    if not settings["enabled"]:
        result["message"] = "Home Assistant controls are disabled"
    elif result["configured"]:
        result["message"] = "Checking Home Assistant connection"
    return result


def _collect_home_assistant_status():
    settings = _read_home_assistant_settings()
    result = _home_assistant_status_placeholder(settings)
    if result["enabled"] and result["configured"]:
        try:
            response = _home_assistant_request(settings, "/api/states")
            if not isinstance(response, list):
                raise RuntimeError("Home Assistant returned an invalid entity list")
            by_id = {item.get("entity_id"): item for item in response if isinstance(item, dict) and isinstance(item.get("entity_id"), str)}
            for entity_id in settings["entities"]:
                item = by_id.get(entity_id)
                if not item:
                    continue
                attributes = item.get("attributes", {}) if isinstance(item.get("attributes"), dict) else {}
                brightness = attributes.get("brightness")
                brightness_pct = round(max(0, min(255, int(brightness))) * 100 / 255) if isinstance(brightness, (int, float)) else None
                color_temp = attributes.get("color_temp_kelvin")
                if not isinstance(color_temp, (int, float)) and isinstance(attributes.get("color_temp"), (int, float)) and attributes["color_temp"] > 0:
                    color_temp = round(1_000_000 / attributes["color_temp"])
                supported_modes = attributes.get("supported_color_modes", [])
                min_kelvin = attributes.get("min_color_temp_kelvin")
                max_kelvin = attributes.get("max_color_temp_kelvin")
                if not isinstance(min_kelvin, (int, float)) and isinstance(attributes.get("max_mireds"), (int, float)) and attributes["max_mireds"] > 0:
                    min_kelvin = round(1_000_000 / attributes["max_mireds"])
                if not isinstance(max_kelvin, (int, float)) and isinstance(attributes.get("min_mireds"), (int, float)) and attributes["min_mireds"] > 0:
                    max_kelvin = round(1_000_000 / attributes["min_mireds"])
                min_kelvin = max(1500, min(10000, round(min_kelvin))) if isinstance(min_kelvin, (int, float)) else 2000
                max_kelvin = max(min_kelvin, min(10000, round(max_kelvin))) if isinstance(max_kelvin, (int, float)) else max(min_kelvin, 6500)
                result["entities"].append({
                    "entity_id": entity_id,
                    "name": str(attributes.get("friendly_name") or entity_id)[:80],
                    "state": str(item.get("state", "unknown"))[:40],
                    "domain": entity_id.split(".", 1)[0],
                    "brightness_pct": brightness_pct,
                    "color_temp_kelvin": round(color_temp) if isinstance(color_temp, (int, float)) else None,
                    "supports_color_temp": "color_temp" in supported_modes or "color_temp_kelvin" in attributes or "color_temp" in attributes,
                    "min_color_temp_kelvin": min_kelvin,
                    "max_color_temp_kelvin": max_kelvin,
                })
            result.update(connected=True, message=f"Connected · {len(result['entities'])} selected entities")
        except Exception as error:
            result["message"] = str(error)[:180]
    return result


def _publish_home_assistant_status(status):
    with HOME_ASSISTANT_STATUS_LOCK:
        HOME_ASSISTANT_STATUS_CACHE.update(updated_at=time.monotonic(), data=copy.deepcopy(status))


def _refresh_home_assistant_status_in_background():
    try:
        _publish_home_assistant_status(_collect_home_assistant_status())
    except Exception as error:
        print(f"PulseDeck Home Assistant status refresh failed: {error}")
    finally:
        HOME_ASSISTANT_STATUS_REFRESH_LOCK.release()


def _read_home_assistant_status(force=False):
    if force:
        HOME_ASSISTANT_STATUS_REFRESH_LOCK.acquire()
        try:
            status = _collect_home_assistant_status()
            _publish_home_assistant_status(status)
            return status
        finally:
            HOME_ASSISTANT_STATUS_REFRESH_LOCK.release()

    now = time.monotonic()
    with HOME_ASSISTANT_STATUS_LOCK:
        cached = HOME_ASSISTANT_STATUS_CACHE.get("data")
        if cached is not None and now - HOME_ASSISTANT_STATUS_CACHE["updated_at"] < HOME_ASSISTANT_STATUS_CACHE_SECONDS:
            return copy.deepcopy(cached)
        stale = copy.deepcopy(cached) if cached is not None else None

    if stale is None:
        stale = _home_assistant_status_placeholder()
    if HOME_ASSISTANT_STATUS_REFRESH_LOCK.acquire(blocking=False):
        try:
            threading.Thread(
                target=_refresh_home_assistant_status_in_background,
                name="pulsedeck-home-assistant-status-refresh",
                daemon=True,
            ).start()
        except RuntimeError:
            HOME_ASSISTANT_STATUS_REFRESH_LOCK.release()
    return stale


@app.get("/api/integrations/home-assistant/config", dependencies=[Depends(require_pc_session)])
def get_home_assistant_config():
    settings = _read_home_assistant_settings()
    return {"enabled": settings["enabled"], "base_url": settings["base_url"], "token_configured": bool(settings["token"]), "entities": settings["entities"]}


@app.put("/api/integrations/home-assistant/config", dependencies=[Depends(require_pc_session)])
def set_home_assistant_config(payload: HomeAssistantConfigPayload):
    _write_home_assistant_settings(payload)
    status = _read_home_assistant_status(force=True)
    return {**status, "entities": status["entities"], "selected_entities": _read_home_assistant_settings()["entities"]}


@app.get("/api/integrations/home-assistant/status", dependencies=[Depends(require_token)])
def get_home_assistant_status():
    return _read_home_assistant_status()


@app.get("/api/integrations/home-assistant/entities", dependencies=[Depends(require_pc_session)])
def list_home_assistant_entities():
    settings = _read_home_assistant_settings()
    try:
        states = _home_assistant_request(settings, "/api/states")
    except Exception as error:
        raise HTTPException(status_code=503, detail=str(error)[:180]) from error
    supported = {"light", "switch", "input_boolean", "scene", "script"}
    entities = []
    for item in states if isinstance(states, list) else []:
        if not isinstance(item, dict):
            continue
        entity_id = item.get("entity_id", "")
        if not isinstance(entity_id, str) or not re.fullmatch(r"(?:light|switch|input_boolean|scene|script)\.[a-z0-9_]+", entity_id):
            continue
        attributes = item.get("attributes", {}) if isinstance(item.get("attributes"), dict) else {}
        entities.append({"entity_id": entity_id, "name": str(attributes.get("friendly_name") or entity_id)[:80], "state": str(item.get("state", "unknown"))[:40], "domain": entity_id.split(".", 1)[0]})
    entities.sort(key=lambda item: (item["domain"], item["name"].casefold()))
    return {"entities": entities[:300]}


@app.post("/api/integrations/home-assistant/action", dependencies=[Depends(require_token)])
def run_home_assistant_action(payload: HomeAssistantActionPayload, request: Request):
    token = request.headers.get("X-API-Token", "")
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest() if token else ""
    if AUTH_SESSION_TYPES.get(token_hash) == "phone" and not _phone_has_widget_control_permission("home_assistant", payload.workspace, payload.page_id):
        raise HTTPException(status_code=403, detail="Enable phone control for this Home Assistant widget in the PC editor first")
    settings = _read_home_assistant_settings()
    if payload.entity_id not in settings["entities"]:
        raise HTTPException(status_code=403, detail="This entity is not enabled in PulseDeck settings")
    domain = payload.entity_id.split(".", 1)[0]
    allowed_domains = {"light", "switch", "input_boolean", "script", "scene"}
    if domain not in allowed_domains:
        raise HTTPException(status_code=422, detail="PulseDeck supports lights, switches, scripts, and scenes")
    if payload.action == "run" and domain not in {"script", "scene"}:
        raise HTTPException(status_code=422, detail="Run is available for scenes and scripts")
    if payload.action in {"brightness", "color_temp"} and domain != "light":
        raise HTTPException(status_code=422, detail="Light adjustments are available for lights only")
    if payload.action not in {"run", "brightness", "color_temp"} and domain in {"script", "scene"}:
        raise HTTPException(status_code=422, detail="Use Run for scenes and scripts")
    service = "turn_on" if payload.action in {"on", "run", "brightness", "color_temp"} else "turn_off" if payload.action == "off" else "toggle"
    service_payload = {"entity_id": payload.entity_id}
    if payload.action == "brightness":
        service_payload["brightness_pct"] = payload.brightness
    elif payload.action == "color_temp":
        service_payload["color_temp_kelvin"] = payload.color_temp_kelvin
    try:
        _home_assistant_request(settings, f"/api/services/{domain}/{service}", method="POST", body=service_payload)
        return _read_home_assistant_status(force=True)
    except Exception as error:
        raise HTTPException(status_code=503, detail=str(error)[:180]) from error


def _read_mqtt_settings():
    try:
        with MQTT_SETTINGS_LOCK, open(MQTT_SETTINGS_PATH, "r", encoding="utf-8") as settings_file:
            stored = json.load(settings_file)
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        stored = {}
    if not isinstance(stored, dict):
        stored = {}
    password = ""
    try:
        protected = base64.b64decode(stored.get("password_protected", ""), validate=True)
        if protected:
            password = unprotect_windows_data(protected).decode("utf-8")
    except Exception:
        pass
    actions = stored.get("actions", [])
    if not isinstance(actions, list):
        actions = []
    clean_actions = []
    seen_ids = set()
    for action in actions[:16]:
        if not isinstance(action, dict):
            continue
        action_id = action.get("id", "")
        label = action.get("label", "")
        topic = action.get("topic", "")
        payload = action.get("payload", "")
        qos = action.get("qos", 0)
        if (not isinstance(action_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", action_id) or action_id in seen_ids or
                not isinstance(label, str) or not label.strip() or len(label) > 48 or
                not isinstance(topic, str) or not topic or len(topic) > 256 or any(mark in topic for mark in ("+", "#")) or
                not isinstance(payload, str) or len(payload) > 512 or qos not in (0, 1)):
            continue
        seen_ids.add(action_id)
        clean_actions.append({"id": action_id, "label": label.strip(), "topic": topic, "payload": payload, "qos": qos})
    host = stored.get("host", "")
    if not isinstance(host, str):
        host = ""
    port = stored.get("port", 1883)
    if not isinstance(port, int) or not 1 <= port <= 65535:
        port = 1883
    username = stored.get("username", "")
    return {"enabled": bool(stored.get("enabled", False)), "host": host, "port": port,
            "username": username if isinstance(username, str) else "", "password": password,
            "tls": bool(stored.get("tls", False)), "actions": clean_actions}


def _mqtt_host_is_valid(host: str):
    candidate = host.strip()
    if not candidate or len(candidate) > 253 or any(char in candidate for char in "/\\@?# "):
        return False
    try:
        ipaddress.ip_address(candidate)
        return True
    except ValueError:
        return bool(re.fullmatch(r"(?i)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.?", candidate))


def _write_mqtt_settings(payload: MqttConfigPayload):
    if not _mqtt_host_is_valid(payload.host):
        raise HTTPException(status_code=422, detail="Enter a broker host name or IP address without a URL scheme")
    actions = []
    seen_ids = set()
    for item in payload.actions:
        action = item.model_dump()
        if any(mark in action["topic"] for mark in ("+", "#")) or action["topic"].startswith("$SYS/"):
            raise HTTPException(status_code=422, detail="Publish topics cannot contain wildcards or use the reserved $SYS namespace")
        if action["id"] in seen_ids:
            raise HTTPException(status_code=422, detail="MQTT action IDs must be unique")
        seen_ids.add(action["id"])
        action["label"] = action["label"].strip()
        actions.append(action)
    current = _read_mqtt_settings()
    password = payload.password or current["password"]
    protected = protect_windows_data(password.encode("utf-8"), "PulseDeck MQTT password") if password else b""
    stored = {"enabled": payload.enabled, "host": payload.host.strip(), "port": payload.port,
              "username": payload.username.strip(), "password_protected": base64.b64encode(protected).decode("ascii"),
              "tls": payload.tls, "actions": actions}
    temporary_path = MQTT_SETTINGS_PATH + ".tmp"
    with MQTT_SETTINGS_LOCK:
        with open(temporary_path, "w", encoding="utf-8") as settings_file:
            json.dump(stored, settings_file, ensure_ascii=False, indent=2)
        os.replace(temporary_path, MQTT_SETTINGS_PATH)
    with MQTT_STATUS_LOCK:
        MQTT_STATUS_CACHE.update(updated_at=0.0, data=None)


def _open_mqtt_connection(settings):
    if not settings["enabled"] or not settings["host"]:
        raise RuntimeError("MQTT controls are disabled")
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"pulsedeck-{uuid.uuid4().hex[:12]}", protocol=mqtt.MQTTv311)
    if settings["username"] or settings["password"]:
        client.username_pw_set(settings["username"] or None, settings["password"] or None)
    if settings["tls"]:
        client.tls_set(cert_reqs=ssl.CERT_REQUIRED, tls_version=ssl.PROTOCOL_TLS_CLIENT)
    result = {"connected": False, "reason": "Broker did not respond"}
    ready = threading.Event()

    def on_connect(_client, _userdata, _flags, reason_code, _properties):
        result["connected"] = reason_code == 0
        result["reason"] = "Connected" if result["connected"] else f"Broker rejected connection ({reason_code})"
        ready.set()

    def on_connect_fail(_client, _userdata):
        result["reason"] = "Could not reach the MQTT broker"
        ready.set()

    client.on_connect = on_connect
    client.on_connect_fail = on_connect_fail
    try:
        client.connect_async(settings["host"], settings["port"], keepalive=15)
        client.loop_start()
        if not ready.wait(3.0):
            raise RuntimeError("MQTT broker connection timed out")
        if not result["connected"]:
            raise RuntimeError(result["reason"])
        return client
    except Exception:
        try:
            client.loop_stop()
            client.disconnect()
        except Exception:
            pass
        raise


def _mqtt_status_placeholder(settings=None):
    settings = settings or _read_mqtt_settings()
    result = {"enabled": settings["enabled"], "configured": bool(settings["host"] and settings["actions"]),
              "connected": False, "message": "MQTT is not configured", "actions": [{"id": item["id"], "label": item["label"]} for item in settings["actions"]]}
    if not settings["enabled"]:
        result["message"] = "MQTT controls are disabled"
    elif settings["host"]:
        result["message"] = "Checking MQTT broker connection"
    return result


def _collect_mqtt_status():
    settings = _read_mqtt_settings()
    result = _mqtt_status_placeholder(settings)
    if result["enabled"] and settings["host"]:
        client = None
        try:
            client = _open_mqtt_connection(settings)
            result.update(connected=True, message="Connected to MQTT broker")
        except Exception as error:
            result["message"] = str(error)[:160]
        finally:
            if client:
                try:
                    client.disconnect()
                    client.loop_stop()
                except Exception:
                    pass
    return result


def _publish_mqtt_status(status):
    with MQTT_STATUS_LOCK:
        MQTT_STATUS_CACHE.update(updated_at=time.monotonic(), data=copy.deepcopy(status))


def _refresh_mqtt_status_in_background():
    try:
        _publish_mqtt_status(_collect_mqtt_status())
    except Exception as error:
        print(f"PulseDeck MQTT status refresh failed: {error}")
    finally:
        MQTT_STATUS_REFRESH_LOCK.release()


def _read_mqtt_status(force=False):
    if force:
        MQTT_STATUS_REFRESH_LOCK.acquire()
        try:
            status = _collect_mqtt_status()
            _publish_mqtt_status(status)
            return status
        finally:
            MQTT_STATUS_REFRESH_LOCK.release()

    now = time.monotonic()
    with MQTT_STATUS_LOCK:
        cached = MQTT_STATUS_CACHE.get("data")
        if cached is not None and now - MQTT_STATUS_CACHE["updated_at"] < MQTT_STATUS_CACHE_SECONDS:
            return copy.deepcopy(cached)
        stale = copy.deepcopy(cached) if cached is not None else None

    if stale is None:
        stale = _mqtt_status_placeholder()
    if MQTT_STATUS_REFRESH_LOCK.acquire(blocking=False):
        try:
            threading.Thread(
                target=_refresh_mqtt_status_in_background,
                name="pulsedeck-mqtt-status-refresh",
                daemon=True,
            ).start()
        except RuntimeError:
            MQTT_STATUS_REFRESH_LOCK.release()
    return stale


@app.get("/api/integrations/mqtt/config", dependencies=[Depends(require_pc_session)])
def get_mqtt_config():
    settings = _read_mqtt_settings()
    return {"enabled": settings["enabled"], "host": settings["host"], "port": settings["port"],
            "username": settings["username"], "password_configured": bool(settings["password"]),
            "tls": settings["tls"], "actions": settings["actions"]}


@app.put("/api/integrations/mqtt/config", dependencies=[Depends(require_pc_session)])
def set_mqtt_config(payload: MqttConfigPayload):
    _write_mqtt_settings(payload)
    return _read_mqtt_status(force=True)


@app.get("/api/integrations/mqtt/status", dependencies=[Depends(require_token)])
def get_mqtt_status():
    return _read_mqtt_status()


@app.post("/api/integrations/mqtt/action", dependencies=[Depends(require_token)])
def run_mqtt_action(payload: MqttActionPayload, request: Request):
    token = request.headers.get("X-API-Token", "")
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest() if token else ""
    if AUTH_SESSION_TYPES.get(token_hash) == "phone" and not _phone_has_widget_control_permission("mqtt", payload.workspace, payload.page_id):
        raise HTTPException(status_code=403, detail="Enable phone control for this MQTT widget in the PC editor first")
    settings = _read_mqtt_settings()
    action = next((item for item in settings["actions"] if item["id"] == payload.action_id), None)
    if not action:
        raise HTTPException(status_code=404, detail="That MQTT action is not configured on this PC")
    client = None
    try:
        client = _open_mqtt_connection(settings)
        info = client.publish(action["topic"], action["payload"], qos=action["qos"], retain=False)
        if info.rc != mqtt.MQTT_ERR_SUCCESS:
            raise RuntimeError("MQTT client could not queue the action")
        info.wait_for_publish(timeout=3)
        if not info.is_published():
            raise RuntimeError("MQTT broker did not confirm the publish")
        return {"status": "ok", "action_id": action["id"]}
    except Exception as error:
        raise HTTPException(status_code=503, detail=str(error)[:160]) from error
    finally:
        if client:
            try:
                client.disconnect()
                client.loop_stop()
            except Exception:
                pass


def _normalize_custom_actions(raw_workspaces):
    if not isinstance(raw_workspaces, dict) or len(raw_workspaces) > 32:
        return {}
    normalized = {}
    for workspace, raw_actions in raw_workspaces.items():
        if not isinstance(workspace, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", workspace) or not isinstance(raw_actions, list):
            continue
        actions = []
        seen_ids = set()
        for raw_action in raw_actions[:32]:
            try:
                action = CustomActionDefinitionPayload.model_validate(raw_action)
            except Exception:
                continue
            if action.id in seen_ids:
                continue
            valid = True
            for step in action.steps:
                if step.kind == "shortcut" and step.shortcut.strip().lower() not in ALLOWED_SHORTCUTS and not is_custom_shortcut(step.shortcut.strip().lower()):
                    valid = False
                elif step.kind == "app" and not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", step.app_id):
                    valid = False
            if valid:
                seen_ids.add(action.id)
                actions.append(action.model_dump())
        normalized[workspace] = actions
    return normalized


def _read_custom_actions():
    try:
        with CUSTOM_ACTIONS_SETTINGS_LOCK, open(CUSTOM_ACTIONS_SETTINGS_PATH, "r", encoding="utf-8") as settings_file:
            stored = json.load(settings_file)
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return {"workspaces": {}}
    return {"workspaces": _normalize_custom_actions(stored.get("workspaces", {})) if isinstance(stored, dict) else {}}


@app.get("/api/custom-actions", dependencies=[Depends(require_token)])
def get_custom_actions(request: Request, workspace: str | None = None):
    settings = _read_custom_actions()["workspaces"]
    token = request.headers.get("X-API-Token", "")
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest() if token else ""
    session_type = AUTH_SESSION_TYPES.get(token_hash)
    if session_type == "phone":
        if not workspace or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", workspace):
            raise HTTPException(status_code=422, detail="Choose a PulseDeck workspace")
        return {"actions": [{"id": item["id"], "label": item["label"]} for item in settings.get(workspace, [])]}
    if session_type != "pc" and not request_is_from_host(request):
        raise HTTPException(status_code=403, detail="Custom action settings are available from this PC only")
    if workspace:
        return {"actions": settings.get(workspace, [])}
    return {"workspaces": settings}


@app.put("/api/custom-actions", dependencies=[Depends(require_pc_session)])
def save_custom_actions(payload: CustomActionsConfigPayload):
    submitted = {key: [action.model_dump() for action in actions] for key, actions in payload.workspaces.items()}
    normalized = _normalize_custom_actions(submitted)
    if sum(len(actions) for actions in normalized.values()) != sum(len(actions) for actions in submitted.values()):
        raise HTTPException(status_code=422, detail="A custom action has an unsupported shortcut, app ID, or duplicate ID")
    temporary_path = CUSTOM_ACTIONS_SETTINGS_PATH + ".tmp"
    with CUSTOM_ACTIONS_SETTINGS_LOCK:
        with open(temporary_path, "w", encoding="utf-8") as settings_file:
            json.dump({"workspaces": normalized}, settings_file, ensure_ascii=False, indent=2)
        os.replace(temporary_path, CUSTOM_ACTIONS_SETTINGS_PATH)
    return {"workspaces": normalized}


@app.post("/api/custom-actions/run", dependencies=[Depends(require_token)])
def run_custom_action(payload: CustomActionRunPayload, request: Request):
    token = request.headers.get("X-API-Token", "")
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest() if token else ""
    session_type = AUTH_SESSION_TYPES.get(token_hash)
    if session_type not in {"pc", "phone"} and not request_is_from_host(request):
        raise HTTPException(status_code=403, detail="Custom actions can run only from a signed-in PulseDeck device")
    if session_type == "phone" and not _phone_has_widget_control_permission("custom_actions", payload.workspace, payload.page_id):
        raise HTTPException(status_code=403, detail="Enable phone control for custom actions on this page first")
    actions = _read_custom_actions()["workspaces"].get(payload.workspace, [])
    action = next((item for item in actions if item["id"] == payload.action_id), None)
    if not action:
        raise HTTPException(status_code=404, detail="That custom action is not configured for this workspace")
    try:
        for step in action["steps"]:
            if step["kind"] == "shortcut":
                trigger_hotkey(HotkeyPayload(shortcut=step["shortcut"], label=action["label"]))
            elif step["kind"] == "app":
                _launch_app(step["app_id"])
            elif step["kind"] == "media":
                trigger_media(MediaPayload(action=step["media_action"], player_id=step.get("player_id") or None))
        return {"status": "ok", "action_id": action["id"], "steps": len(action["steps"])}
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(status_code=502, detail="PulseDeck could not complete this custom action") from error


def _read_discord_settings():
    try:
        with DISCORD_SETTINGS_LOCK, open(DISCORD_SETTINGS_PATH, "r", encoding="utf-8") as settings_file:
            data = json.load(settings_file)
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    mute = data.get("mute_shortcut", "ctrl+shift+m")
    deafen = data.get("deafen_shortcut", "ctrl+shift+d")
    if not isinstance(mute, str) or not _is_discord_shortcut(mute):
        mute = "ctrl+shift+m"
    if not isinstance(deafen, str) or not _is_discord_shortcut(deafen):
        deafen = "ctrl+shift+d"
    return {"enabled": bool(data.get("enabled", False)), "mute_shortcut": mute.lower(), "deafen_shortcut": deafen.lower()}


def _is_discord_shortcut(shortcut: str):
    normalized = shortcut.strip().lower()
    return is_single_custom_shortcut(normalized) and "windows" not in normalized.split("+")


def _discord_status():
    settings = _read_discord_settings()
    process_names = {"discord.exe", "discordptb.exe", "discordcanary.exe", "discorddevelopment.exe"}
    app_running = False
    try:
        app_running = any((process.info.get("name") or "").casefold() in process_names for process in psutil.process_iter(["name"]))
    except (psutil.Error, OSError):
        app_running = False
    return {"enabled": settings["enabled"], "configured": True, "connected": settings["enabled"] and app_running,
            "app_running": app_running,
            "message": "Discord desktop is running" if app_running else "Open the Discord desktop app on this PC",
            "mute_shortcut": settings["mute_shortcut"], "deafen_shortcut": settings["deafen_shortcut"]}


@app.get("/api/integrations/discord/config", dependencies=[Depends(require_pc_session)])
def get_discord_config():
    return _read_discord_settings()


@app.put("/api/integrations/discord/config", dependencies=[Depends(require_pc_session)])
def set_discord_config(payload: DiscordConfigPayload):
    for shortcut in (payload.mute_shortcut, payload.deafen_shortcut):
        if not _is_discord_shortcut(shortcut):
            raise HTTPException(status_code=422, detail="Use one valid keyboard shortcut for each Discord action")
    settings = {"enabled": payload.enabled, "mute_shortcut": payload.mute_shortcut.strip().lower(), "deafen_shortcut": payload.deafen_shortcut.strip().lower()}
    temporary_path = DISCORD_SETTINGS_PATH + ".tmp"
    with DISCORD_SETTINGS_LOCK:
        with open(temporary_path, "w", encoding="utf-8") as settings_file:
            json.dump(settings, settings_file, ensure_ascii=False, indent=2)
        os.replace(temporary_path, DISCORD_SETTINGS_PATH)
    return _discord_status()


@app.get("/api/integrations/discord/status", dependencies=[Depends(require_token)])
def get_discord_status():
    return _discord_status()


@app.post("/api/integrations/discord/action", dependencies=[Depends(require_token)])
def run_discord_action(payload: DiscordActionPayload, request: Request):
    token = request.headers.get("X-API-Token", "")
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest() if token else ""
    session_type = AUTH_SESSION_TYPES.get(token_hash)
    if session_type == "phone" and not _phone_has_widget_control_permission("discord", payload.workspace, payload.page_id):
        raise HTTPException(status_code=403, detail="Enable phone control for Discord on this page first")
    if session_type not in {"pc", "phone"} and not request_is_from_host(request):
        raise HTTPException(status_code=403, detail="Discord controls require a signed-in PulseDeck device")
    settings = _read_discord_settings()
    status = _discord_status()
    if not settings["enabled"]:
        raise HTTPException(status_code=403, detail="Enable Discord controls from the PC editor first")
    if not status["app_running"]:
        raise HTTPException(status_code=409, detail="Open Discord desktop on this PC first")
    try:
        keyboard.send(settings["mute_shortcut"] if payload.action == "mute" else settings["deafen_shortcut"])
        return {"status": "ok", "action": payload.action}
    except Exception as error:
        raise HTTPException(status_code=502, detail="Windows could not send the Discord keybind") from error


@app.get("/api/phone-dashboard")
def get_phone_dashboard_settings(_username: str = Depends(require_token)):
    settings, revision = read_phone_dashboard_settings_snapshot()
    return {**settings, "revision": revision}


@app.put("/api/phone-dashboard")
def update_phone_dashboard_settings(
    payload: PhoneDashboardSettings,
    _username: str = Depends(require_pc_session),
):
    global PHONE_DASHBOARD_SETTINGS_REVISION
    settings = normalize_phone_dashboard_settings(payload)
    temporary_path = PHONE_DASHBOARD_SETTINGS_PATH + ".tmp"
    with PHONE_DASHBOARD_SETTINGS_LOCK:
        with open(temporary_path, "w", encoding="utf-8") as settings_file:
            json.dump(settings, settings_file, ensure_ascii=False, indent=2)
        os.replace(temporary_path, PHONE_DASHBOARD_SETTINGS_PATH)
        PHONE_DASHBOARD_SETTINGS_REVISION += 1
    return settings


@app.get("/", include_in_schema=False)
def serve_frontend():
    index_path = os.path.join(FRONTEND_DIR, "index.html")
    if not os.path.isfile(index_path):
        raise HTTPException(status_code=404, detail="PulseDeck's frontend is deployed separately")
    return FileResponse(index_path)


@app.get("/account", include_in_schema=False)
def serve_account_page():
    return serve_frontend()


@app.get("/api/auth/status")
def get_auth_status(request: Request):
    with auth_db() as connection:
        account = connection.execute("SELECT email, email_verified FROM account WHERE id = 1").fetchone()
    from_host = request_is_from_host(request)
    return {
        "account_configured": account is not None,
        "can_create_account": from_host or ALLOW_REMOTE_ACCOUNT_SETUP,
        "can_reset_password": from_host,
        "email_recovery_configured": EMAIL_RECOVERY_CONFIGURED,
        "recovery_email_verified": bool(account and account[0] and account[1]),
    }


def account_profile_result(row):
    display_name = row[3]
    if not display_name:
        display_name = (row[6] or row[0] or "").split("@", 1)[0].replace(".", " ").replace("_", " ").replace("-", " ").strip()
    return {
        "username": row[0],
        "email": row[6] or "",
        "recovery_email": row[1] or "",
        "recovery_email_verified": bool(row[2]),
        "email_recovery_configured": EMAIL_RECOVERY_CONFIGURED,
        "display_name": display_name,
        "phone_number": row[4] or "",
        "profile_photo": row[5],
    }


@app.get("/api/account/profile")
def get_account_profile(username: str = Depends(require_token)):
    if username == "legacy":
        raise HTTPException(status_code=403, detail="Sign in with your PulseDeck account to view the profile")
    with auth_db() as connection:
        row = connection.execute(
            "SELECT username, email, email_verified, display_name, phone_number, profile_photo, account_email FROM account WHERE id = 1"
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="PulseDeck account not found")
    return account_profile_result(row)


@app.post("/api/account/profile")
def update_account_profile(payload: AccountProfileUpdate, username: str = Depends(require_token)):
    if username == "legacy":
        raise HTTPException(status_code=403, detail="Sign in with your PulseDeck account to update the profile")
    requested_username = payload.username.strip()
    if not requested_username:
        raise HTTPException(status_code=422, detail="Username is required")
    display_name = payload.display_name.strip()
    contact_email = normalize_email(payload.email) if payload.email.strip() else ""
    phone_number = payload.phone_number.strip()
    profile_photo = payload.profile_photo
    if profile_photo:
        match = re.fullmatch(r"data:image/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]*={0,2})", profile_photo)
        if not match:
            raise HTTPException(status_code=422, detail="Use a PNG, JPEG, or WebP profile photo")
        try:
            photo_bytes = base64.b64decode(match.group(1), validate=True)
        except ValueError as error:
            raise HTTPException(status_code=422, detail="The profile photo could not be read") from error
        if not photo_bytes or len(photo_bytes) > 1024 * 1024:
            raise HTTPException(status_code=422, detail="The profile photo must be smaller than 1 MB")
    with AUTH_LOCK, auth_db() as connection:
        account = connection.execute("SELECT username FROM account WHERE id = 1").fetchone()
        if not account:
            raise HTTPException(status_code=404, detail="PulseDeck account not found")
        current_username = account[0]
        existing_usernames = connection.execute("SELECT username FROM account WHERE id != 1").fetchall()
        if any(existing[0].casefold() == requested_username.casefold() for existing in existing_usernames):
            raise HTTPException(status_code=409, detail="That username is already in use")
        cursor = connection.execute(
            "UPDATE account SET username = ?, display_name = ?, account_email = ?, phone_number = ?, profile_photo = ? WHERE id = 1",
            (requested_username, display_name, contact_email, phone_number, profile_photo),
        )
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="PulseDeck account not found")
        row = connection.execute(
            "SELECT username, email, email_verified, display_name, phone_number, profile_photo, account_email FROM account WHERE id = 1"
        ).fetchone()
        if current_username != requested_username:
            connection.execute("UPDATE api_sessions SET username = ? WHERE username = ?", (requested_username, current_username))
            for token_hash, session_username in list(AUTH_SESSIONS.items()):
                if session_username == current_username:
                    AUTH_SESSIONS[token_hash] = requested_username
            for pairing_code, (owner, expires_at) in list(AUTH_PAIRINGS.items()):
                if owner == current_username:
                    AUTH_PAIRINGS[pairing_code] = (requested_username, expires_at)
    return account_profile_result(row)


@app.get("/api/connect-info")
def get_connect_info():
    if FRONTEND_PUBLIC_URL:
        public_url = urllib.parse.urlparse(FRONTEND_PUBLIC_URL)
        urls = [FRONTEND_PUBLIC_URL] if public_url.scheme == "https" else []
    else:
        addresses = set()
        for interface_addresses in psutil.net_if_addrs().values():
            for address in interface_addresses:
                if address.family != socket.AF_INET:
                    continue
                try:
                    ip = ipaddress.ip_address(address.address)
                except ValueError:
                    continue
                if ip.is_private and not ip.is_loopback and not ip.is_link_local:
                    addresses.add(str(ip))
        urls = [f"https://{address}:{int(os.getenv('PHONE_API_PORT', '8002'))}" for address in sorted(addresses)]
    return {
        "urls": urls,
        "server_instance_id": SERVER_INSTANCE_ID,
        "certificate_sha256": PHONE_TLS_FINGERPRINT,
    }


@app.post("/api/auth/register")
def register_account(credentials: AccountCredentials, request: Request):
    if not request_is_from_host(request) and not ALLOW_REMOTE_ACCOUNT_SETUP:
        raise HTTPException(status_code=403, detail="Create the PulseDeck account from the PC running PulseDeck.")
    username = credentials.username.strip()
    if not username:
        raise HTTPException(status_code=422, detail="Username is required")
    email = normalize_email(credentials.email) if credentials.email else None
    if email and not EMAIL_RECOVERY_CONFIGURED:
        raise HTTPException(status_code=503, detail="Configure SMTP on the PulseDeck host before adding recovery email")
    verification_required = False
    with AUTH_LOCK, auth_db() as connection:
        if connection.execute("SELECT 1 FROM account WHERE id = 1").fetchone():
            raise HTTPException(status_code=409, detail="An account is already set up on this PC")
        if email:
            challenge = create_recovery_token(connection, 1, "verify_email", email)
            link_base = account_link_base(request)
            send_account_email(
                email,
                "Verify your PulseDeck recovery email",
                f"Open this link to verify the recovery email for PulseDeck:\n\n{link_base}/account#verify-email={urllib.parse.quote(challenge)}\n\nThis link expires in 30 minutes. If you did not create this account, you can ignore this email.",
            )
            verification_required = True
        salt = secrets.token_bytes(16)
        connection.execute(
            "INSERT INTO account (id, username, salt, password_hash, email, email_verified) VALUES (1, ?, ?, ?, ?, 0)",
            (username, salt, password_digest(credentials.password, salt), email),
        )
    return {"token": issue_session(username), "username": username, "remember": True, "email_verification_required": verification_required, "email": email}


@app.post("/api/auth/login")
def login_account(credentials: AccountCredentials, request: Request):
    client_key = "local"  # The PC hosts a single local account.
    now = time.monotonic()
    recent_attempts = [stamp for stamp in AUTH_ATTEMPTS.get(client_key, []) if now - stamp < 60]
    if len(recent_attempts) >= 8:
        AUTH_ATTEMPTS[client_key] = recent_attempts
        raise HTTPException(status_code=429, detail="Too many login attempts. Wait one minute and try again.")
    with auth_db() as connection:
        row = connection.execute("SELECT username, salt, password_hash FROM account WHERE id = 1").fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Create an account on this PC first")
    username, salt, expected_hash = row
    supplied_hash = password_digest(credentials.password, salt)
    supplied_username = credentials.username.strip().casefold().encode("utf-8")
    if not hmac.compare_digest(username.casefold().encode("utf-8"), supplied_username) or not hmac.compare_digest(supplied_hash, expected_hash):
        recent_attempts.append(now)
        AUTH_ATTEMPTS[client_key] = recent_attempts
        raise HTTPException(status_code=401, detail="Username or password is incorrect")
    AUTH_ATTEMPTS.pop(client_key, None)
    if credentials.device_name:
        device_id = uuid.uuid4().hex
        device_name = credentials.device_name.strip() or phone_device_name(request.headers.get("user-agent", ""))
        token = issue_session(
            username,
            persistent=True,
            session_type="phone",
            device_id=device_id,
            device_name=device_name,
        )
        return {
            "token": token,
            "username": username,
            "remember": True,
            "device_id": device_id,
            "device_name": device_name,
        }
    return {"token": issue_session(username, persistent=True), "username": username, "remember": True}


@app.post("/api/auth/reset")
def reset_account_password(credentials: AccountCredentials, request: Request):
    if not request_is_from_host(request):
        raise HTTPException(status_code=403, detail="For security, reset the password from the PC running PulseDeck.")
    requested_username = credentials.username.strip()
    with AUTH_LOCK:
        with auth_db() as connection:
            row = connection.execute("SELECT username FROM account WHERE id = 1").fetchone()
            if not row or not hmac.compare_digest(row[0].casefold().encode("utf-8"), requested_username.casefold().encode("utf-8")):
                raise HTTPException(status_code=404, detail="Account not found on this PC")
            username = row[0]
            salt = secrets.token_bytes(16)
            connection.execute(
                "UPDATE account SET salt = ?, password_hash = ? WHERE id = 1",
                (salt, password_digest(credentials.password, salt)),
            )
            connection.execute("DELETE FROM api_sessions")
            connection.execute("DELETE FROM account_recovery_tokens")
        AUTH_SESSIONS.clear()
        AUTH_SESSION_TYPES.clear()
    return {"token": issue_session(username), "username": username, "remember": True}


@app.get("/api/auth/recovery/status")
def get_recovery_status(username: str = Depends(require_token)):
    with auth_db() as connection:
        row = connection.execute("SELECT email, email_verified FROM account WHERE id = 1").fetchone()
    email = row[0] if row else None
    masked = None
    if email and "@" in email:
        local, domain = email.split("@", 1)
        masked = f"{local[:1]}{'*' * max(2, min(len(local) - 1, 6))}@{domain}"
    return {"email_recovery_configured": EMAIL_RECOVERY_CONFIGURED, "email_verified": bool(row and row[1]), "email_masked": masked}


@app.post("/api/auth/recovery/email")
def set_recovery_email(payload: RecoveryEmailRequest, request: Request, username: str = Depends(require_token)):
    if not EMAIL_RECOVERY_CONFIGURED:
        raise HTTPException(status_code=503, detail="Email recovery is not configured on this PulseDeck host")
    email = normalize_email(payload.email)
    link_base = account_link_base(request)
    with AUTH_LOCK, auth_db() as connection:
        duplicate = connection.execute("SELECT id FROM account WHERE lower(email) = ? AND id != 1", (email,)).fetchone()
        if duplicate:
            raise HTTPException(status_code=409, detail="That email address is already used by another account")
        connection.execute("DELETE FROM account_recovery_tokens WHERE account_id = 1 AND purpose = 'verify_email'")
        token = create_recovery_token(connection, 1, "verify_email", email)
        connection.execute("UPDATE account SET email = ?, email_verified = 0 WHERE id = 1", (email,))
        send_account_email(
            email,
            "Verify your PulseDeck recovery email",
            f"Open this link to verify the recovery email for PulseDeck:\n\n{link_base}/account#verify-email={urllib.parse.quote(token)}\n\nThis link expires in 30 minutes. If you did not request this, you can ignore this email.",
        )
    return {"status": "verification_sent"}


@app.post("/api/auth/recovery/verify-email")
def verify_recovery_email(payload: RecoveryEmailVerification):
    token_hash = hashlib.sha256(payload.token.encode("utf-8")).hexdigest()
    with AUTH_LOCK, auth_db() as connection:
        row = connection.execute(
            "SELECT account_id, email, expires_at FROM account_recovery_tokens WHERE token_hash = ? AND purpose = 'verify_email'",
            (token_hash,),
        ).fetchone()
        if not row or row[2] <= time.time():
            raise HTTPException(status_code=400, detail="This email verification link has expired or was already used")
        account_id, email, _expires_at = row
        connection.execute("UPDATE account SET email = ?, email_verified = 1 WHERE id = ?", (email, account_id))
        connection.execute("DELETE FROM account_recovery_tokens WHERE token_hash = ?", (token_hash,))
    return {"status": "email_verified"}


@app.post("/api/auth/recovery/request")
def request_password_recovery(payload: RecoveryRequest, request: Request):
    generic_response = {"status": "if_recovery_email_is_verified_a_link_was_sent"}
    if not EMAIL_RECOVERY_CONFIGURED:
        raise HTTPException(status_code=503, detail="Email recovery is not configured on this PulseDeck host")
    client_key = request.client.host if request.client else "unknown"
    now = time.time()
    recent = [stamp for stamp in RECOVERY_REQUEST_ATTEMPTS.get(client_key, []) if now - stamp < 3600]
    if len(recent) >= 5:
        RECOVERY_REQUEST_ATTEMPTS[client_key] = recent
        return generic_response
    recent.append(now)
    RECOVERY_REQUEST_ATTEMPTS[client_key] = recent
    identifier = payload.identifier.strip().casefold()
    token = None
    email = None
    with AUTH_LOCK, auth_db() as connection:
        row = connection.execute(
            "SELECT id, username, email FROM account WHERE lower(username) = ? OR lower(email) = ?",
            (identifier, identifier),
        ).fetchone()
        if row:
            account_id, _username, email = row
            verified = connection.execute("SELECT email_verified FROM account WHERE id = ?", (account_id,)).fetchone()
            if email and verified and verified[0]:
                connection.execute("DELETE FROM account_recovery_tokens WHERE account_id = ? AND purpose = 'reset_password'", (account_id,))
                token = create_recovery_token(connection, account_id, "reset_password")
    if token and email:
        link_base = account_link_base(request)
        try:
            send_account_email(
                email,
                "Reset your PulseDeck password",
                f"Open this link to reset your PulseDeck password:\n\n{link_base}/account#recover={urllib.parse.quote(token)}\n\nThis one-time link expires in 30 minutes. If you did not request a reset, ignore this email; your password will not change.",
            )
        except HTTPException:
            with AUTH_LOCK, auth_db() as connection:
                connection.execute("DELETE FROM account_recovery_tokens WHERE token_hash = ?", (hashlib.sha256(token.encode("utf-8")).hexdigest(),))
    return generic_response


@app.post("/api/auth/recovery/complete")
def complete_password_recovery(payload: RecoveryCompletion):
    token_hash = hashlib.sha256(payload.token.encode("utf-8")).hexdigest()
    with AUTH_LOCK, auth_db() as connection:
        row = connection.execute(
            "SELECT account_id, expires_at FROM account_recovery_tokens WHERE token_hash = ? AND purpose = 'reset_password'",
            (token_hash,),
        ).fetchone()
        if not row or row[1] <= time.time():
            raise HTTPException(status_code=400, detail="This password reset link has expired or was already used")
        account_id = row[0]
        account = connection.execute("SELECT username FROM account WHERE id = ?", (account_id,)).fetchone()
        if not account:
            raise HTTPException(status_code=400, detail="The account for this reset link no longer exists")
        username = account[0]
        salt = secrets.token_bytes(16)
        connection.execute(
            "UPDATE account SET salt = ?, password_hash = ? WHERE id = ?",
            (salt, password_digest(payload.password, salt), account_id),
        )
        connection.execute("DELETE FROM api_sessions")
        connection.execute("DELETE FROM account_recovery_tokens WHERE account_id = ?", (account_id,))
        AUTH_SESSIONS.clear()
        AUTH_SESSION_TYPES.clear()
    return {"token": issue_session(username), "username": username, "remember": True}


@app.post("/api/auth/logout")
def logout_account(x_api_token: str | None = Header(default=None)):
    if x_api_token:
        token_hash = hashlib.sha256(x_api_token.encode("utf-8")).hexdigest()
        with AUTH_LOCK, auth_db() as connection:
            connection.execute("DELETE FROM api_sessions WHERE token_hash = ?", (token_hash,))
            AUTH_SESSIONS.pop(token_hash, None)
            AUTH_SESSION_TYPES.pop(token_hash, None)
    return {"status": "ok"}

ARTWORK_CACHE: dict[str, tuple[str, float | None]] = {}
# Launch targets are fixed here so a browser request can never supply a command or path.
APP_LAUNCHERS = {
    "spotify": {"label": "Spotify", "protocol": "spotify:"},
    "chrome": {
        "label": "Chrome", "executable": "chrome.exe",
        "paths": [
            os.path.join(os.environ.get("LOCALAPPDATA", ""), "Google", "Chrome", "Application", "chrome.exe"),
            os.path.join(os.environ.get("PROGRAMFILES", "C:\\Program Files"), "Google", "Chrome", "Application", "chrome.exe"),
            os.path.join(os.environ.get("PROGRAMFILES(X86)", "C:\\Program Files (x86)"), "Google", "Chrome", "Application", "chrome.exe"),
        ],
    },
    "edge": {
        "label": "Edge", "executable": "msedge.exe",
        "paths": [
            os.path.join(os.environ.get("PROGRAMFILES(X86)", "C:\\Program Files (x86)"), "Microsoft", "Edge", "Application", "msedge.exe"),
            os.path.join(os.environ.get("PROGRAMFILES", "C:\\Program Files"), "Microsoft", "Edge", "Application", "msedge.exe"),
        ],
    },
    "vscode": {
        "label": "VS Code", "executable": "Code.exe",
        "paths": [
            os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Microsoft VS Code", "Code.exe"),
            os.path.join(os.environ.get("PROGRAMFILES", "C:\\Program Files"), "Microsoft VS Code", "Code.exe"),
        ],
    },
    "explorer": {"label": "Explorer", "paths": [os.path.join(os.environ.get("WINDIR", "C:\\Windows"), "explorer.exe")]},
    "notepad": {"label": "Notepad", "paths": [os.path.join(os.environ.get("WINDIR", "C:\\Windows"), "System32", "notepad.exe")]},
}

START_MENU_APPS_CACHE_TTL_SECONDS = 60.0
START_MENU_APPS_CACHE_CONDITION = threading.Condition()
START_MENU_APPS_CACHE = {"updated_at": 0.0, "apps": None, "refreshing": False}


def resolve_launcher_executable(app_id: str) -> str | None:
    launcher = APP_LAUNCHERS[app_id]
    for candidate in launcher.get("paths", []):
        if candidate and os.path.isfile(candidate):
            return candidate

    executable = launcher.get("executable")
    if executable:
        app_path_key = rf"Software\Microsoft\Windows\CurrentVersion\App Paths\{executable}"
        for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            try:
                with winreg.OpenKey(hive, app_path_key) as key:
                    registered_path, _ = winreg.QueryValueEx(key, None)
                registered_path = registered_path.strip().strip('"')
                if os.path.isfile(registered_path):
                    return registered_path
            except (OSError, ValueError):
                continue
    return None


def _scan_start_menu_apps():
    """Return launchable shortcuts from the current and common Windows Start Menus."""
    roots = {
        os.path.join(os.environ.get("APPDATA", ""), "Microsoft", "Windows", "Start Menu", "Programs"),
        os.path.join(os.environ.get("PROGRAMDATA", "C:\\ProgramData"), "Microsoft", "Windows", "Start Menu", "Programs"),
    }
    apps = []
    seen = set()
    for root in roots:
        if not os.path.isdir(root):
            continue
        for directory, _, filenames in os.walk(root):
            for filename in filenames:
                if not filename.lower().endswith((".lnk", ".url")) or "discord" in filename.casefold():
                    continue
                shortcut = os.path.abspath(os.path.join(directory, filename))
                normalized = os.path.normcase(shortcut)
                if normalized in seen:
                    continue
                seen.add(normalized)
                app_id = "shortcut-" + hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:32]
                apps.append({"id": app_id, "label": os.path.splitext(filename)[0], "shortcut": shortcut})
    apps.sort(key=lambda item: item["label"].casefold())
    return apps


def _refresh_start_menu_apps():
    try:
        apps = _scan_start_menu_apps()
    except Exception:
        apps = None
    with START_MENU_APPS_CACHE_CONDITION:
        if apps is not None:
            START_MENU_APPS_CACHE["apps"] = apps
            START_MENU_APPS_CACHE["updated_at"] = time.monotonic()
        START_MENU_APPS_CACHE["refreshing"] = False
        START_MENU_APPS_CACHE_CONDITION.notify_all()
    return apps


def discover_start_menu_apps():
    """Return a cached catalog, refreshing stale Start Menu entries off-request."""
    refresh_in_background = False
    refresh_synchronously = False
    with START_MENU_APPS_CACHE_CONDITION:
        apps = START_MENU_APPS_CACHE["apps"]
        if apps is None:
            while START_MENU_APPS_CACHE["refreshing"] and START_MENU_APPS_CACHE["apps"] is None:
                START_MENU_APPS_CACHE_CONDITION.wait()
            apps = START_MENU_APPS_CACHE["apps"]
            if apps is None and not START_MENU_APPS_CACHE["refreshing"]:
                START_MENU_APPS_CACHE["refreshing"] = True
                refresh_synchronously = True
        elif (time.monotonic() - START_MENU_APPS_CACHE["updated_at"] >= START_MENU_APPS_CACHE_TTL_SECONDS
              and not START_MENU_APPS_CACHE["refreshing"]):
            START_MENU_APPS_CACHE["refreshing"] = True
            refresh_in_background = True

        cached_apps = [dict(app) for app in apps] if apps is not None else []

    if refresh_synchronously:
        _refresh_start_menu_apps()
        with START_MENU_APPS_CACHE_CONDITION:
            apps = START_MENU_APPS_CACHE["apps"]
            return [dict(app) for app in apps] if apps is not None else []

    if refresh_in_background:
        try:
            threading.Thread(
                target=_refresh_start_menu_apps,
                name="pulsedeck-start-menu-refresh",
                daemon=True,
            ).start()
        except RuntimeError:
            with START_MENU_APPS_CACHE_CONDITION:
                START_MENU_APPS_CACHE["refreshing"] = False
                START_MENU_APPS_CACHE_CONDITION.notify_all()

    return cached_apps


@app.on_event("startup")
def warm_start_menu_app_catalog():
    """Build the first Start Menu snapshot before the editor requests its catalog."""
    with START_MENU_APPS_CACHE_CONDITION:
        if START_MENU_APPS_CACHE["apps"] is not None or START_MENU_APPS_CACHE["refreshing"]:
            return
        START_MENU_APPS_CACHE["refreshing"] = True
    try:
        threading.Thread(
            target=_refresh_start_menu_apps,
            name="pulsedeck-start-menu-warmup",
            daemon=True,
        ).start()
    except RuntimeError:
        with START_MENU_APPS_CACHE_CONDITION:
            START_MENU_APPS_CACHE["refreshing"] = False
            START_MENU_APPS_CACHE_CONDITION.notify_all()


@app.post("/api/auth/pairing")
def create_pairing_code(request: Request, username: str = Depends(require_token)):
    if not request_is_from_host(request) and not ALLOW_REMOTE_ACCOUNT_SETUP:
        raise HTTPException(status_code=403, detail="Generate a phone pairing QR from the PC running PulseDeck.")
    code = secrets.token_urlsafe(32)
    code_hash = hashlib.sha256(code.encode("utf-8")).hexdigest()
    now = time.time()
    expires_at = now + PAIRING_TTL_SECONDS
    with PAIRING_LOCK:
        expired = [key for key, (owner, expiry) in AUTH_PAIRINGS.items() if expiry <= now or owner == username]
        for key in expired:
            AUTH_PAIRINGS.pop(key, None)
        AUTH_PAIRINGS[code_hash] = (username, expires_at)
    return {"code": code, "expires_in": PAIRING_TTL_SECONDS}


def phone_device_name(user_agent: str) -> str:
    lowered = user_agent.casefold()
    if "ipad" in lowered:
        return "iPad"
    if "iphone" in lowered:
        return "iPhone"
    if "android" in lowered:
        return "Android phone"
    return "Phone"


@app.post("/api/auth/pair")
def pair_phone(pairing: PairingRequest, request: Request):
    code_hash = hashlib.sha256(pairing.code.encode("utf-8")).hexdigest()
    with PAIRING_LOCK:
        entry = AUTH_PAIRINGS.pop(code_hash, None)
    if not entry or entry[1] <= time.time():
        raise HTTPException(status_code=401, detail="This pairing QR has expired or was already used. Refresh it on the PC.")
    username = entry[0]
    device_name = pairing.device_name or phone_device_name(request.headers.get("user-agent", ""))
    device_id = uuid.uuid4().hex
    token = issue_session(username, persistent=True, session_type="phone", device_id=device_id, device_name=device_name)
    return {"token": token, "username": username, "remember": True, "device_id": device_id, "device_name": device_name}


def require_phone_device(username: str, token: str | None) -> tuple[str, str]:
    if not token:
        raise HTTPException(status_code=401, detail="Phone sign-in is required")
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    with auth_db() as connection:
        row = connection.execute(
            "SELECT device_id FROM api_sessions WHERE token_hash = ? AND username = ? AND session_type = 'phone'",
            (token_hash, username),
        ).fetchone()
    if not row or not row[0]:
        raise HTTPException(status_code=403, detail="This session is not paired as a phone")
    return token_hash, row[0]


@app.post("/api/phones/presence")
def update_phone_presence(
    payload: PhonePresence,
    username: str = Depends(require_token),
    x_api_token: str | None = Header(default=None),
):
    token_hash, device_id = require_phone_device(username, x_api_token)
    with auth_db() as connection:
        connection.execute(
            "INSERT INTO phone_details (device_id, battery, wifi_connected, bluetooth_enabled, connection_type, reported_at) VALUES (?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(device_id) DO UPDATE SET battery=excluded.battery, wifi_connected=excluded.wifi_connected, bluetooth_enabled=excluded.bluetooth_enabled, connection_type=excluded.connection_type, reported_at=excluded.reported_at",
            (device_id, payload.battery, int(payload.wifi_connected), int(payload.bluetooth_enabled), payload.connection_type, time.time()),
        )
        connection.execute("UPDATE api_sessions SET last_seen = ? WHERE token_hash = ?", (time.time(), token_hash))
    return {"status": "updated", "device_id": device_id}


@app.post("/api/phones/wallpaper")
def upload_phone_wallpaper(
    payload: PhoneWallpaper,
    username: str = Depends(require_token),
    x_api_token: str | None = Header(default=None),
):
    token_hash, device_id = require_phone_device(username, x_api_token)
    match = re.fullmatch(r"data:image/(jpeg|png|webp);base64,([A-Za-z0-9+/]*={0,2})", payload.data_url)
    if not match:
        raise HTTPException(status_code=422, detail="Choose a JPEG, PNG, or WebP image")
    extension = {"jpeg": ".jpg", "png": ".png", "webp": ".webp"}[match.group(1)]
    try:
        image_bytes = base64.b64decode(match.group(2), validate=True)
    except ValueError as error:
        raise HTTPException(status_code=422, detail="The wallpaper image could not be read") from error
    if not image_bytes or len(image_bytes) > 1_500_000:
        raise HTTPException(status_code=413, detail="Choose an image smaller than 1.5 MB")
    valid_header = (
        (extension == ".jpg" and image_bytes.startswith(b"\xff\xd8\xff"))
        or (extension == ".png" and image_bytes.startswith(b"\x89PNG\r\n\x1a\n"))
        or (extension == ".webp" and image_bytes.startswith(b"RIFF") and image_bytes[8:12] == b"WEBP")
    )
    if not valid_header:
        raise HTTPException(status_code=422, detail="The selected file is not a supported image")

    for old_extension in (".jpg", ".png", ".webp"):
        old_path = os.path.join(PHONE_WALLPAPER_DIR, f"{device_id}{old_extension}")
        if os.path.isfile(old_path):
            try:
                os.remove(old_path)
            except OSError:
                pass
    filename = f"{device_id}{extension}"
    image_path = os.path.join(PHONE_WALLPAPER_DIR, filename)
    temp_path = image_path + ".tmp"
    with open(temp_path, "wb") as image_file:
        image_file.write(image_bytes)
    os.replace(temp_path, image_path)
    updated_at = time.time()
    with auth_db() as connection:
        connection.execute(
            "INSERT INTO phone_details (device_id, wallpaper_updated_at, reported_at) VALUES (?, ?, ?) "
            "ON CONFLICT(device_id) DO UPDATE SET wallpaper_updated_at=excluded.wallpaper_updated_at, reported_at=excluded.reported_at",
            (device_id, updated_at, updated_at),
        )
        connection.execute("UPDATE api_sessions SET last_seen = ? WHERE token_hash = ?", (updated_at, token_hash))
    return {"status": "uploaded", "updated_at": updated_at}


@app.post("/api/phones/ble-presence")
def update_phone_ble_presence(
    payload: PhoneTelemetry,
    username: str = Depends(require_pc_session),
):
    if abs(int(time.time()) - payload.timestamp) > 60:
        raise HTTPException(status_code=401, detail="Bluetooth status report expired")
    with auth_db() as connection:
        row = connection.execute(
            "SELECT token_hash FROM api_sessions WHERE username = ? AND session_type = 'phone' AND device_id = ? ORDER BY created_at DESC LIMIT 1",
            (username, payload.device_id),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="This phone is not paired with PulseDeck")
    message = "|".join((
        payload.device_id,
        str(payload.timestamp),
        str(payload.battery),
        str(int(payload.wifi_connected)),
        str(int(payload.bluetooth_enabled)),
        payload.connection_type,
    ))
    expected = hmac.new(bytes.fromhex(row[0]), message.encode("utf-8"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, payload.signature):
        raise HTTPException(status_code=401, detail="Bluetooth status report could not be authenticated")
    now = time.time()
    with auth_db() as connection:
        connection.execute(
            "INSERT INTO phone_details (device_id, battery, wifi_connected, bluetooth_enabled, connection_type, reported_at) VALUES (?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(device_id) DO UPDATE SET battery=excluded.battery, wifi_connected=excluded.wifi_connected, bluetooth_enabled=excluded.bluetooth_enabled, connection_type=excluded.connection_type, reported_at=excluded.reported_at",
            (payload.device_id, payload.battery, int(payload.wifi_connected), int(payload.bluetooth_enabled), payload.connection_type, now),
        )
        connection.execute(
            "UPDATE api_sessions SET last_seen = ? WHERE username = ? AND session_type = 'phone' AND device_id = ?",
            (now, username, payload.device_id),
        )
    return {"status": "updated", "device_id": payload.device_id}


@app.get("/api/phones")
def get_connected_phones(username: str = Depends(require_pc_session)):
    now = time.time()
    with auth_db() as connection:
        rows = connection.execute(
            "SELECT s.device_id, s.device_name, s.created_at, s.last_seen, d.battery, d.wifi_connected, d.bluetooth_enabled, d.connection_type, d.wallpaper_updated_at, d.reported_at FROM api_sessions s LEFT JOIN phone_details d ON d.device_id = s.device_id WHERE s.username = ? AND s.session_type = 'phone' ORDER BY s.created_at DESC",
            (username,),
        ).fetchall()
    return {
        "phones": [
            {
                "id": row[0],
                "name": row[1] or "Phone",
                "paired_at": row[2],
                "last_seen": row[3],
                "connected": row[3] is not None and now - row[3] <= 45,
                "battery": row[4],
                "wifi_connected": None if row[5] is None else bool(row[5]),
                "bluetooth_enabled": None if row[6] is None else bool(row[6]),
                "connection_type": row[7],
                "wallpaper_updated_at": row[8],
                "presence_updated_at": row[9],
                "has_wallpaper": row[8] is not None,
            }
            for row in rows
        ]
    }


@app.get("/api/phones/{device_id}/wallpaper")
def get_phone_wallpaper(device_id: str, username: str = Depends(require_pc_session)):
    if not re.fullmatch(r"[a-f0-9]{32}", device_id):
        raise HTTPException(status_code=404, detail="Wallpaper not found")
    with auth_db() as connection:
        row = connection.execute(
            "SELECT 1 FROM api_sessions WHERE username = ? AND session_type = 'phone' AND device_id = ?",
            (username, device_id),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Wallpaper not found")
    for extension, media_type in ((".jpg", "image/jpeg"), (".png", "image/png"), (".webp", "image/webp")):
        path = os.path.join(PHONE_WALLPAPER_DIR, f"{device_id}{extension}")
        if os.path.isfile(path):
            return FileResponse(path, media_type=media_type, headers={"Cache-Control": "private, max-age=60"})
    raise HTTPException(status_code=404, detail="This phone has not shared a wallpaper")


@app.post("/api/phones/{device_id}/remove")
def remove_connected_phone(device_id: str, username: str = Depends(require_pc_session)):
    with AUTH_LOCK, auth_db() as connection:
        rows = connection.execute(
            "SELECT token_hash FROM api_sessions WHERE username = ? AND session_type = 'phone' AND device_id = ?",
            (username, device_id),
        ).fetchall()
        if not rows:
            raise HTTPException(status_code=404, detail="That phone is no longer paired")
        connection.execute(
            "DELETE FROM api_sessions WHERE username = ? AND session_type = 'phone' AND device_id = ?",
            (username, device_id),
        )
        connection.execute("DELETE FROM phone_details WHERE device_id = ?", (device_id,))
        for (token_hash,) in rows:
            AUTH_SESSIONS.pop(token_hash, None)
            AUTH_SESSION_TYPES.pop(token_hash, None)
    for extension in (".jpg", ".png", ".webp"):
        path = os.path.join(PHONE_WALLPAPER_DIR, f"{device_id}{extension}")
        if os.path.isfile(path):
            try:
                os.remove(path)
            except OSError:
                pass
    return {"status": "removed", "device_id": device_id}


def fetch_album_art(artist: str, title: str) -> str:
    """Look up cover artwork in the iTunes Search API and cache the result."""
    cache_key = f"{artist} - {title}".casefold()
    cached = ARTWORK_CACHE.get(cache_key)
    now = time.monotonic()
    if cached and (cached[1] is None or cached[1] > now):
        return cached[0]
    if cached:
        del ARTWORK_CACHE[cache_key]

    artwork = ""
    try:
        query = urllib.parse.quote(f"{artist} {title}")
        url = f"https://itunes.apple.com/search?term={query}&media=music&entity=song&limit=1"
        request = urllib.request.Request(url, headers={"User-Agent": "PulseDeck/1.0"})
        with urllib.request.urlopen(request, timeout=2.0) as response:
            data = json.loads(response.read().decode("utf-8"))
        if data.get("resultCount", 0) > 0:
            artwork = data["results"][0].get("artworkUrl100", "").replace("100x100bb", "300x300bb")
    except Exception:
        # Album art is optional; status and controls should keep working offline.
        pass

    # Keep memory use bounded if Spotify reports many tracks during a long session.
    if len(ARTWORK_CACHE) >= 100:
        ARTWORK_CACHE.pop(next(iter(ARTWORK_CACHE)))
    # Keep misses briefly so a network outage does not trigger a request every poll.
    expires_at = None if artwork else now + 300
    ARTWORK_CACHE[cache_key] = (artwork, expires_at)
    return artwork


async def get_active_media_session(player_id=None, sessions=None):
    """Choose the requested Windows media session, or follow the active player."""
    if sessions is None:
        manager = await MediaManager.request_async()
        sessions = list(manager.get_sessions())
    if player_id:
        return next((session for session in sessions
                     if (session.source_app_user_model_id or "") == player_id), None)
    for session in sessions:
        try:
            if session.get_playback_info().playback_status == GlobalSystemMediaTransportControlsSessionPlaybackStatus.PLAYING:
                return session
        except Exception:
            continue
    return sessions[0] if sessions else None


async def get_spotify_session(sessions=None):
    """Find Spotify's Windows media session, independent of the foreground app."""
    if sessions is None:
        manager = await MediaManager.request_async()
        sessions = list(manager.get_sessions())
    return next((session for session in sessions
                 if "spotify" in (session.source_app_user_model_id or "").casefold()), None)


def media_time_seconds(value):
    """Convert a WinRT TimeSpan to seconds across supported Python projections."""
    if value is None:
        return None
    total_seconds = getattr(value, "total_seconds", None)
    if callable(total_seconds):
        return float(total_seconds())
    ticks = getattr(value, "duration", None)
    if ticks is not None:
        return float(ticks) / 10_000_000
    if isinstance(value, (int, float)):
        return float(value) / 10_000_000
    return None


def add_media_timeline(track, session):
    """Attach timeline data when a Windows media provider exposes it."""
    try:
        timeline = session.get_timeline_properties()
        start = media_time_seconds(timeline.start_time)
        end = media_time_seconds(timeline.end_time)
        position = media_time_seconds(timeline.position)
        min_seek = media_time_seconds(timeline.min_seek_time)
        max_seek = media_time_seconds(timeline.max_seek_time)
        if start is None or end is None or position is None or end <= start:
            return

        duration = end - start
        track.update({
            "position": max(0.0, min(duration, position - start)),
            "duration": duration,
            "seek_min": max(0.0, (min_seek - start) if min_seek is not None else 0.0),
            "seek_max": min(duration, (max_seek - start) if max_seek is not None else duration),
        })
        controls = session.get_playback_info().controls
        track["seekable"] = bool(controls.is_playback_position_enabled) and track["seek_max"] > track["seek_min"]
    except Exception:
        # Some media providers expose track metadata without a timeline.
        pass


def get_cached_spotify_status_track():
    """Return stale Spotify metadata immediately and refresh it off the status path."""
    now = time.monotonic()
    with SPOTIFY_STATUS_CACHE_LOCK:
        cached = copy.deepcopy(SPOTIFY_STATUS_CACHE["data"])
        should_refresh = (
            not SPOTIFY_STATUS_CACHE["refreshing"]
            and now - SPOTIFY_STATUS_CACHE["attempted_at"] >= 3.0
        )
        if should_refresh:
            SPOTIFY_STATUS_CACHE["refreshing"] = True
            SPOTIFY_STATUS_CACHE["attempted_at"] = now

    if should_refresh:
        def refresh():
            try:
                track = spotify_current_track()
                with SPOTIFY_STATUS_CACHE_LOCK:
                    if track:
                        SPOTIFY_STATUS_CACHE["data"] = track
            except Exception as error:
                print(f"Spotify status refresh failed: {error}")
            finally:
                with SPOTIFY_STATUS_CACHE_LOCK:
                    SPOTIFY_STATUS_CACHE["refreshing"] = False
                    SPOTIFY_STATUS_CACHE["attempted_at"] = time.monotonic()

        try:
            threading.Thread(
                target=refresh,
                name="pulsedeck-spotify-status",
                daemon=True,
            ).start()
        except RuntimeError:
            with SPOTIFY_STATUS_CACHE_LOCK:
                SPOTIFY_STATUS_CACHE["refreshing"] = False

    return cached


async def read_spotify_track(sessions=None):
    track = {
        "title": "Not Playing", "artist": "Spotify Paused", "is_playing": False,
        "artwork": "", "position": 0, "duration": 0, "seek_min": 0,
        "seek_max": 0, "seekable": False,
    }
    session = await get_spotify_session(sessions)
    if not session:
        return read_spotify_window_track() or get_cached_spotify_status_track() or track

    properties = await session.try_get_media_properties_async()
    title = (properties.title or "").strip()
    artist = (properties.artist or "").strip()
    if not title:
        # An idle Windows media session can exist while Spotify's Web API still
        # reports the user's current or paused track.
        return get_cached_spotify_status_track() or track
    if title:
        track["title"] = title
        track["artist"] = artist or "Spotify"
    track["is_playing"] = (
        session.get_playback_info().playback_status
        == GlobalSystemMediaTransportControlsSessionPlaybackStatus.PLAYING
    )
    add_media_timeline(track, session)

    return track


def read_spotify_window_track():
    """Fallback for Spotify clients that expose their track only in the window title."""
    result = None

    def inspect_window(hwnd, _):
        nonlocal result
        if not win32gui.IsWindowVisible(hwnd):
            return
        _, pid = win32process.GetWindowThreadProcessId(hwnd)
        pid &= 0xFFFFFFFF
        try:
            if psutil.Process(pid).name().lower() != "spotify.exe":
                return
            text = win32gui.GetWindowText(hwnd).strip()
            if text:
                result = text
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass

    try:
        win32gui.EnumWindows(inspect_window, None)
    except Exception:
        return None
    if not result:
        return None

    title = result.removesuffix(" - Spotify").strip()
    for separator in (" - ", " — ", " • "):
        if separator in title:
            song, artist = (part.strip() for part in title.split(separator, 1))
            if song and artist:
                return {
                    "title": song,
                    "artist": artist,
                    # Window titles provide metadata, not playback state. Keep the
                    # state unknown so the UI does not incorrectly report paused.
                    "is_playing": None,
                    "artwork": "",
                    "position": 0,
                    "duration": 0,
                    "seek_min": 0,
                    "seek_max": 0,
                    "seekable": False,
                }
    return None


def get_spotify_track():
    """Read Spotify's media metadata and cover art from its Windows media session."""
    try:
        return asyncio.run(read_spotify_track())
    except Exception:
        fallback = read_spotify_window_track()
        if fallback:
            return fallback
        api_track = spotify_current_track()
        return api_track or {
            "title": "Not Playing", "artist": "Spotify Paused", "is_playing": False,
            "artwork": "", "position": 0, "duration": 0, "seek_min": 0,
            "seek_max": 0, "seekable": False,
        }


def media_source_label(source_id: str) -> str:
    source = (source_id or "").split("!")[0].strip()
    name = os.path.splitext(os.path.basename(source))[0]
    folded = name.casefold()
    aliases = (("msedge", "Microsoft Edge"), ("chrome", "Chrome"), ("firefox", "Firefox"),
               ("spotify", "Spotify"), ("vlc", "VLC"), ("wmplayer", "Windows Media Player"),
               ("zunemusic", "Media Player"), ("groove", "Groove Music"))
    return next((label for key, label in aliases if key in folded), name.replace(".", " ").strip().title() or "Windows media")


async def read_active_media_track(player_id=None, sessions=None):
    session = await get_active_media_session(player_id, sessions)
    if session is None:
        if player_id:
            return {"title": "Player unavailable", "artist": "Start this player on your PC", "source": "Selected player",
                    "is_playing": False, "artwork": "", "position": 0, "duration": 0,
                    "seek_min": 0, "seek_max": 0, "seekable": False}
        fallback = await read_spotify_track(sessions)
        fallback["source"] = "Spotify" if fallback.get("title") != "Not Playing" else "No player"
        return fallback

    source = media_source_label(session.source_app_user_model_id)
    properties = await session.try_get_media_properties_async()
    title = (properties.title or "").strip()
    artist = (properties.artist or "").strip()
    if not title and "spotify" in source.casefold():
        fallback = await read_spotify_track(sessions)
        fallback["source"] = "Spotify"
        return fallback

    track = {
        "title": title or "Nothing playing",
        "artist": artist or source,
        "source": source,
        "is_playing": session.get_playback_info().playback_status == GlobalSystemMediaTransportControlsSessionPlaybackStatus.PLAYING,
        "artwork": "", "position": 0, "duration": 0,
        "seek_min": 0, "seek_max": 0, "seekable": False,
    }
    add_media_timeline(track, session)
    return track


def get_active_media_track(player_id=None):
    try:
        return asyncio.run(read_active_media_track(player_id))
    except Exception:
        if player_id:
            return {"title": "Player unavailable", "artist": "Start this player on your PC", "source": "Selected player",
                    "is_playing": False, "artwork": "", "position": 0, "duration": 0,
                    "seek_min": 0, "seek_max": 0, "seekable": False}
        fallback = read_spotify_window_track()
        if fallback:
            fallback["source"] = "Spotify"
            return fallback
        return {"title": "Nothing playing", "artist": "Start music on your PC", "source": "No player",
                "is_playing": False, "artwork": "", "position": 0, "duration": 0,
                "seek_min": 0, "seek_max": 0, "seekable": False}


async def control_active_media_session(action: str, position_seconds=None, player_id=None):
    session = await get_active_media_session(player_id)
    if session is None:
        return None
    controls = session.get_playback_info().controls
    if action == "play_pause":
        return await session.try_toggle_play_pause_async()
    if action == "next":
        return await session.try_skip_next_async()
    if action == "prev":
        return await session.try_skip_previous_async()
    if action == "seek":
        if position_seconds is None or not controls.is_playback_position_enabled:
            return False
        timeline = session.get_timeline_properties()
        start = media_time_seconds(timeline.start_time) or 0.0
        min_seek = media_time_seconds(timeline.min_seek_time)
        max_seek = media_time_seconds(timeline.max_seek_time)
        target = start + max(0.0, position_seconds)
        if min_seek is not None:
            target = max(target, min_seek)
        if max_seek is not None:
            target = min(target, max_seek)
        return await session.try_change_playback_position_async(int(target * 10_000_000))
    return False


def spotify_token_row():
    with auth_db() as connection:
        row = connection.execute(
            "SELECT access_token, refresh_token, expires_at FROM spotify_credentials WHERE id = 1"
        ).fetchone()
    return row


def spotify_save_tokens(payload, previous_refresh=""):
    refresh_token = payload.get("refresh_token") or previous_refresh
    if not payload.get("access_token") or not refresh_token:
        raise RuntimeError("Spotify did not return the required tokens")
    expires_at = time.time() + max(60, int(payload.get("expires_in", 3600)) - 30)
    with auth_db() as connection:
        connection.execute(
            "INSERT INTO spotify_credentials (id, access_token, refresh_token, expires_at) VALUES (1, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET access_token=excluded.access_token, refresh_token=excluded.refresh_token, expires_at=excluded.expires_at",
            (payload["access_token"], refresh_token, expires_at),
        )


def spotify_access_token():
    if not SPOTIFY_CLIENT_ID or not SPOTIFY_CLIENT_SECRET:
        return None
    row = spotify_token_row()
    if not row:
        return None
    access_token, refresh_token, expires_at = row
    if expires_at > time.time():
        return access_token
    encoded = base64.b64encode(f"{SPOTIFY_CLIENT_ID}:{SPOTIFY_CLIENT_SECRET}".encode()).decode()
    headers = {"Authorization": f"Basic {encoded}", "Content-Type": "application/x-www-form-urlencoded"}
    request = urllib.request.Request(
        "https://accounts.spotify.com/api/token",
        data=urllib.parse.urlencode({"grant_type": "refresh_token", "refresh_token": refresh_token}).encode(),
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            payload = json.loads(response.read().decode("utf-8"))
        spotify_save_tokens(payload, refresh_token)
        return payload["access_token"]
    except Exception as exc:
        print(f"Spotify token refresh failed: {exc}")
        return None


def spotify_api_call(method, path, payload=None):
    token = spotify_access_token()
    if not token:
        return None
    url = f"https://api.spotify.com/v1{path}"
    headers = {"Accept": "application/json", "Authorization": f"Bearer {token}"}
    body = None
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            raw = response.read()
        return json.loads(raw.decode("utf-8")) if raw else {}
    except urllib.error.HTTPError as exc:
        if exc.code == 204:
            return {}
        if exc.code == 401:
            return None
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Spotify API returned HTTP {exc.code}: {detail[:300]}") from exc


def spotify_current_track():
    try:
        data = spotify_api_call("GET", "/me/player/currently-playing")
        item = (data or {}).get("item")
        if not item:
            return None
        images = item.get("album", {}).get("images", [])
        return {
            "title": item.get("name") or "Not Playing",
            "artist": ", ".join(artist.get("name", "") for artist in item.get("artists", []) if artist.get("name")) or "Spotify",
            "is_playing": bool(data.get("is_playing")),
            "device_id": (data.get("device") or {}).get("id"),
            "artwork": images[0].get("url", "") if images else "",
            "position": max(0, data.get("progress_ms") or 0) / 1000,
            "duration": max(0, item.get("duration_ms") or 0) / 1000,
            "seek_min": 0,
            "seek_max": max(0, item.get("duration_ms") or 0) / 1000,
            "seekable": True,
        }
    except Exception:
        return None


def spotify_api_control(action, position_seconds=None):
    devices_result = spotify_api_call("GET", "/me/player/devices")
    devices = (devices_result or {}).get("devices", [])
    # This host controls the PC, so never redirect playback to a phone or a
    # speaker simply because it is the first Spotify Connect device returned.
    device = next((
        item for item in devices
        if item.get("type", "").casefold() == "computer" and item.get("id") and not item.get("is_restricted")
    ), None)
    if not device:
        try:
            os.startfile("spotify:")
            time.sleep(2)
            devices_result = spotify_api_call("GET", "/me/player/devices")
            devices = (devices_result or {}).get("devices", [])
            device = next((
                item for item in devices
                if item.get("type", "").casefold() == "computer" and item.get("id") and not item.get("is_restricted")
            ), None)
        except (OSError, RuntimeError):
            device = None
    if not device:
        raise RuntimeError("Spotify desktop is not available as a playback device. Open Spotify on this PC and try again; PulseDeck will not send music to your phone.")

    current = spotify_current_track()
    if current and current.get("device_id") != device["id"]:
        # If Spotify is playing elsewhere, move that same playback to this PC.
        spotify_api_call("PUT", "/me/player", {"device_ids": [device["id"]], "play": True})
        if action == "play_pause":
            return True
        current["is_playing"] = True
    if action == "play_pause":
        if current and current["is_playing"]:
            method, path = "PUT", "/me/player/pause"
        else:
            method, path = "PUT", "/me/player/play"
    elif action in {"next", "prev"}:
        method = "POST"
        path = "/me/player/next" if action == "next" else "/me/player/previous"
    elif action == "seek":
        method = "PUT"
        path = f"/me/player/seek?position_ms={max(0, int(position_seconds or 0) * 1000)}"
    else:
        return False

    path += ("&" if "?" in path else "?") + urllib.parse.urlencode({"device_id": device["id"]})
    return spotify_api_call(method, path) is not None


def get_active_app():
    try:
        hwnd = win32gui.GetForegroundWindow()
        _, pid = win32process.GetWindowThreadProcessId(hwnd)
        pid &= 0xFFFFFFFF
        return psutil.Process(pid).name()
    except (psutil.NoSuchProcess, psutil.AccessDenied, OSError, ValueError):
        return "Desktop"



APP_DISPLAY_NAMES = {
    "chrome.exe": "Google Chrome",
    "msedge.exe": "Microsoft Edge",
    "firefox.exe": "Firefox",
    "code.exe": "Visual Studio Code",
    "spotify.exe": "Spotify",
    "vlc.exe": "VLC media player",
    "wallpaper64.exe": "Wallpaper Engine",
}


def audio_session_key(session) -> str:
    identifier = session.InstanceIdentifier
    key = API_TOKEN or AUTH_SESSION_KEY
    return hmac.new(key.encode("utf-8"), identifier.encode("utf-8"), "sha256").hexdigest()


def get_session_volumes():
    apps = []
    master_level = None
    CoInitialize()
    try:
        for session in AudioUtilities.GetAllSessions():
            try:
                if not session.Process:
                    continue
                process_name = session.Process.name().lower()
                if process_name in {"audiodg.exe", "system"}:
                    continue
                # Keep Spotify available in the mixer while paused; its Windows session
                # often remains present but transitions to the inactive state.
                if session.State != 1 and process_name != "spotify.exe":
                    continue
                name = APP_DISPLAY_NAMES.get(
                    process_name,
                    os.path.splitext(os.path.basename(process_name))[0].replace("_", " ").title(),
                )
                apps.append({
                    "id": audio_session_key(session),
                    "name": name,
                    "process": process_name,
                    "volume": round(session.SimpleAudioVolume.GetMasterVolume(), 3),
                })
            except Exception:
                # A stale or inaccessible session should not hide other sessions.
                continue
        try:
            device = AudioUtilities.GetSpeakers()
            master = device.EndpointVolume
            master_level = round(master.GetMasterVolumeLevelScalar(), 3)
        except Exception:
            pass
    finally:
        CoUninitialize()
    return {"apps": apps, "master": master_level}


def set_session_volume(session_id: str, level: float) -> bool:
    level = max(0.0, min(1.0, level))
    CoInitialize()
    try:
        for session in AudioUtilities.GetAllSessions():
            try:
                if hmac.compare_digest(audio_session_key(session), session_id):
                    session.SimpleAudioVolume.SetMasterVolume(level, None)
                    return True
            except Exception:
                continue
    finally:
        CoUninitialize()
    return False


def set_master_volume(level: float):
    level = max(0.0, min(1.0, level))
    CoInitialize()
    try:
        device = AudioUtilities.GetSpeakers()
        volume = device.EndpointVolume
        if level == 0:
            volume.SetMute(1, None)
        elif volume.GetMute():
            volume.SetMute(0, None)
        volume.SetMasterVolumeLevelScalar(level, None)
    finally:
        CoUninitialize()


@app.get("/api/status", dependencies=[Depends(require_token)])
def get_live_status(player_id: str | None = None):
    cache_key = "host"
    now = time.monotonic()
    launch_refresh = False
    with STATUS_CACHE_LOCK:
        cached = STATUS_CACHE.get(cache_key)
        if cached and now - cached[0] < 0.9:
            snapshot = cached[1]
        elif cached:
            snapshot = cached[1]
            if cache_key not in STATUS_REFRESHING and STATUS_REFRESH_SLOTS.acquire(blocking=False):
                STATUS_REFRESHING.add(cache_key)
                launch_refresh = True
        else:
            # Do not make the first PC or phone request wait on WinRT, COM, or
            # a slow media provider. Publish a complete placeholder snapshot,
            # then let the normal single-flight refresh fill it in.
            snapshot = _empty_live_status_snapshot()
            STATUS_CACHE[cache_key] = (now - 1.0, snapshot)
            if cache_key not in STATUS_REFRESHING and STATUS_REFRESH_SLOTS.acquire(blocking=False):
                STATUS_REFRESHING.add(cache_key)
                launch_refresh = True
    if launch_refresh:
        try:
            threading.Thread(
                target=_refresh_status_in_background,
                args=(cache_key,),
                name="pulsedeck-status-refresh",
                daemon=True,
            ).start()
        except RuntimeError:
            with STATUS_CACHE_LOCK:
                STATUS_REFRESHING.discard(cache_key)
            STATUS_REFRESH_SLOTS.release()
    return _project_live_status(snapshot, player_id)


def _empty_live_status_snapshot():
    return {
        "media_by_player": {},
        "media_players": [],
        "active_media_player": None,
        "preferred_media_player": None,
        "fallback_media": {
            "title": "Nothing playing", "artist": "Start music on your PC",
            "source": "No player", "is_playing": False, "artwork": "",
            "position": 0, "duration": 0, "seek_min": 0, "seek_max": 0,
            "seekable": False,
        },
        "active_app": "",
        "volumes": {"apps": [], "master": None},
    }


def _refresh_live_status(cache_key: str):
    refresh_lock = STATUS_REFRESH_LOCKS[hash(cache_key) % len(STATUS_REFRESH_LOCKS)]
    with refresh_lock:
        # All selected-player views share one single-flight Windows host read.
        with STATUS_CACHE_LOCK:
            cached = STATUS_CACHE.get(cache_key)
            if cached and time.monotonic() - cached[0] < 0.9:
                return cached[1]
        snapshot = _capture_live_status()
        with STATUS_CACHE_LOCK:
            STATUS_CACHE[cache_key] = (time.monotonic(), snapshot)
            if len(STATUS_CACHE) > 8:
                oldest = min(STATUS_CACHE, key=lambda key: STATUS_CACHE[key][0])
                if oldest != cache_key:
                    STATUS_CACHE.pop(oldest, None)
    return snapshot


def _refresh_status_in_background(cache_key: str):
    try:
        _refresh_live_status(cache_key)
    except Exception as error:
        print(f"PulseDeck status refresh failed: {error}")
    finally:
        with STATUS_CACHE_LOCK:
            STATUS_REFRESHING.discard(cache_key)
        STATUS_REFRESH_SLOTS.release()


def _capture_live_status():
    try:
        media_snapshot = asyncio.run(read_media_snapshot())
    except Exception:
        # A failed WinRT snapshot must not trigger a second media-manager read
        # from the same refresh path. Keep audio and active-app reporting alive.
        media_snapshot = _empty_live_status_snapshot()
    media_snapshot["active_app"] = get_active_app()
    media_snapshot["volumes"] = get_session_volumes()
    return media_snapshot


def _project_live_status(snapshot, player_id=None):
    selected_player_id = player_id or snapshot.get("preferred_media_player")
    media = snapshot.get("media_by_player", {}).get(selected_player_id) if selected_player_id else None
    if media is None:
        if player_id:
            media = {
                "title": "Player unavailable", "artist": "Start this player on your PC",
                "source": "Selected player", "is_playing": False, "artwork": "",
                "position": 0, "duration": 0, "seek_min": 0, "seek_max": 0,
                "seekable": False,
            }
        else:
            media = snapshot.get("fallback_media", {
                "title": "Nothing playing", "artist": "Start music on your PC",
                "source": "No player", "is_playing": False, "artwork": "",
                "position": 0, "duration": 0, "seek_min": 0, "seek_max": 0,
                "seekable": False,
            })
    if media.get("source") not in {"No player", "Selected player"}:
        _schedule_artwork_lookup("host", media, selected_player_id)
    return {
        "media": copy.deepcopy(media),
        "media_players": copy.deepcopy(snapshot.get("media_players", [])),
        "active_media_player": snapshot.get("active_media_player"),
        "active_app": snapshot.get("active_app", ""),
        "volumes": copy.deepcopy(snapshot.get("volumes", [])),
    }


async def read_media_snapshot():
    try:
        manager = await asyncio.wait_for(
            MediaManager.request_async(), timeout=MEDIA_MANAGER_TIMEOUT_SECONDS,
        )
    except Exception:
        # Keep the independent Spotify fallback available without requesting
        # the same Windows media manager a second time on this refresh.
        snapshot = _empty_live_status_snapshot()
        try:
            snapshot["fallback_media"] = await asyncio.wait_for(
                read_spotify_track([]), timeout=MEDIA_PLAYER_TIMEOUT_SECONDS,
            )
        except Exception:
            pass
        return snapshot
    sessions = list(manager.get_sessions())
    sessions_by_player = {}
    for session in sessions:
        source_id = session.source_app_user_model_id or ""
        if not source_id:
            continue
        try:
            is_playing = session.get_playback_info().playback_status == GlobalSystemMediaTransportControlsSessionPlaybackStatus.PLAYING
        except Exception:
            is_playing = False
        existing = sessions_by_player.get(source_id)
        if existing is None or (is_playing and not existing[1]):
            sessions_by_player[source_id] = (session, is_playing)
    players = sorted({
        (session.source_app_user_model_id or ""): media_source_label(session.source_app_user_model_id or "")
        for session, _ in sessions_by_player.values()
    }.items(), key=lambda item: (item[1].casefold(), item[0].casefold()))
    active_id = next((source_id for source_id, (_, is_playing) in sessions_by_player.items() if is_playing), None)
    preferred_id = active_id or next(iter(sessions_by_player), None)
    media_items = list(sessions_by_player.items())
    read_slots = asyncio.Semaphore(4)

    async def read_player(source_id, session):
        async with read_slots:
            try:
                return await asyncio.wait_for(
                    read_active_media_track(source_id, [session]), timeout=MEDIA_PLAYER_TIMEOUT_SECONDS,
                )
            except Exception:
                # One hung or stale media provider must not hide every other player.
                return {
                    "title": "Player unavailable",
                    "artist": "This Windows player did not respond",
                    "source": media_source_label(source_id),
                    "is_playing": False, "artwork": "", "position": 0,
                    "duration": 0, "seek_min": 0, "seek_max": 0,
                    "seekable": False,
                }

    player_tracks = await asyncio.gather(*(
        read_player(source_id, session)
        for source_id, (session, _) in media_items
    ))
    media_by_player = {
        source_id: track
        for (source_id, _), track in zip(media_items, player_tracks)
    }
    if media_by_player:
        fallback_media = None
    else:
        try:
            fallback_media = await asyncio.wait_for(
                read_active_media_track(None, sessions), timeout=MEDIA_PLAYER_TIMEOUT_SECONDS,
            )
        except Exception:
            fallback_media = {
                "title": "Nothing playing", "artist": "Start music on your PC",
                "source": "No player", "is_playing": False, "artwork": "",
                "position": 0, "duration": 0, "seek_min": 0, "seek_max": 0,
                "seekable": False,
            }
    return {
        "media_by_player": media_by_player,
        "media_players": [{"id": item[0], "name": item[1]} for item in players],
        "active_media_player": active_id,
        "preferred_media_player": preferred_id,
        "fallback_media": fallback_media,
    }


async def _read_windows_media_artwork(player_id, title, artist):
    """Read a Windows media thumbnail away from the status request path."""
    try:
        manager = await MediaManager.request_async()
        session = await get_active_media_session(player_id, list(manager.get_sessions()))
        if session is None:
            return ""
        properties = await session.try_get_media_properties_async()
        if ((properties.title or "").strip() != title
                or (properties.artist or "").strip() != artist
                or properties.thumbnail is None):
            return ""
        stream = await properties.thumbnail.open_read_async()
        size = int(stream.size)
        # Keep both the worker and the in-memory artwork cache bounded.
        if size <= 0 or size > 1024 * 1024:
            return ""
        from winrt.windows.storage.streams import Buffer, DataReader, InputStreamOptions
        buffer = Buffer(size)
        await stream.read_async(buffer, size, InputStreamOptions.NONE)
        reader = DataReader.from_buffer(buffer)
        image_bytes = bytearray(size)
        reader.read_bytes(image_bytes)
        mime = stream.content_type or "image/jpeg"
        return f"data:{mime};base64,{base64.b64encode(image_bytes).decode('ascii')}"
    except Exception:
        # Album-art enrichment is optional; a failed lookup must not affect playback.
        return ""


def _schedule_artwork_lookup(cache_key, media, player_id=None):
    artist = (media.get("artist") or "").strip()
    title = (media.get("title") or "").strip()
    if not artist or not title or media.get("artwork"):
        return
    lookup_key = f"{artist} - {title}".casefold()
    with ARTWORK_LOOKUPS_LOCK:
        cached_artwork = ARTWORK_RESULTS.get(lookup_key)
        if cached_artwork:
            media["artwork"] = cached_artwork
            return
        now = time.monotonic()
        last_attempt = ARTWORK_LOOKUP_ATTEMPTS.get(lookup_key)
        if (lookup_key in ARTWORK_LOOKUPS
                or (last_attempt is not None and now - last_attempt < ARTWORK_LOOKUP_RETRY_SECONDS)
                or not ARTWORK_LOOKUP_SLOTS.acquire(blocking=False)):
            return
        ARTWORK_LOOKUPS.add(lookup_key)
        ARTWORK_LOOKUP_ATTEMPTS[lookup_key] = now
        if len(ARTWORK_LOOKUP_ATTEMPTS) > 512:
            expired = [key for key, attempted_at in ARTWORK_LOOKUP_ATTEMPTS.items()
                       if now - attempted_at >= ARTWORK_LOOKUP_RETRY_SECONDS]
            for key in expired:
                ARTWORK_LOOKUP_ATTEMPTS.pop(key, None)
            while len(ARTWORK_LOOKUP_ATTEMPTS) > 384:
                oldest = min(ARTWORK_LOOKUP_ATTEMPTS, key=ARTWORK_LOOKUP_ATTEMPTS.get)
                ARTWORK_LOOKUP_ATTEMPTS.pop(oldest, None)

    def load_artwork():
        try:
            artwork = asyncio.run(_read_windows_media_artwork(player_id, title, artist))
            if not artwork:
                artwork = fetch_album_art(artist, title)
            if artwork:
                with ARTWORK_LOOKUPS_LOCK:
                    ARTWORK_RESULTS.pop(lookup_key, None)
                    ARTWORK_RESULTS[lookup_key] = artwork
                    while (len(ARTWORK_RESULTS) > ARTWORK_RESULTS_LIMIT
                           or sum(len(item) for item in ARTWORK_RESULTS.values()) > ARTWORK_RESULTS_BYTES_LIMIT):
                        ARTWORK_RESULTS.pop(next(iter(ARTWORK_RESULTS)))
                with STATUS_CACHE_LOCK:
                    for _, snapshot in STATUS_CACHE.values():
                        media_items = list(snapshot.get("media_by_player", {}).values())
                        media_items.extend((snapshot.get("media", {}), snapshot.get("fallback_media", {})))
                        for current_media in media_items:
                            if (current_media and current_media.get("title") == title
                                    and current_media.get("artist") == artist):
                                current_media["artwork"] = artwork
        finally:
            with ARTWORK_LOOKUPS_LOCK:
                ARTWORK_LOOKUPS.discard(lookup_key)
            ARTWORK_LOOKUP_SLOTS.release()

    try:
        threading.Thread(target=load_artwork, name="pulsedeck-artwork", daemon=True).start()
    except RuntimeError:
        with ARTWORK_LOOKUPS_LOCK:
            ARTWORK_LOOKUPS.discard(lookup_key)
            ARTWORK_LOOKUP_ATTEMPTS.pop(lookup_key, None)
        ARTWORK_LOOKUP_SLOTS.release()


@app.get("/api/stream", dependencies=[Depends(require_token)])
async def stream_live_status(
    request: Request,
    player_id: str | None = None,
    x_api_token: str | None = Header(default=None),
):
    token_hash = hashlib.sha256(x_api_token.encode("utf-8")).hexdigest() if x_api_token else None
    with AUTH_LOCK:
        session_type = AUTH_SESSION_TYPES.get(token_hash) if token_hash else None
    if token_hash and session_type is None:
        if API_TOKEN and hmac.compare_digest(x_api_token, API_TOKEN):
            # The legacy static host token has no revocable session row.
            pass
        else:
            with auth_db() as connection:
                row = connection.execute(
                    "SELECT session_type FROM api_sessions WHERE token_hash = ?",
                    (token_hash,),
                ).fetchone()
            if not row or row[0] not in {"pc", "phone"}:
                raise HTTPException(status_code=401, detail="This device session is no longer active")
            session_type = row[0]

    def session_is_active():
        if session_type not in {"pc", "phone"}:
            return True
        with AUTH_LOCK:
            return (
                AUTH_SESSION_TYPES.get(token_hash) == session_type
                and token_hash in AUTH_SESSIONS
            )

    def auth_error_event():
        message = json.dumps({"message": "This device session is no longer active"})
        return f"event: auth-error\ndata: {message}\n\n"

    async def events():
        last_payload = None
        last_media_track = None
        last_artwork = None
        last_auxiliary = {}
        last_phone_dashboard_revision = None
        while not await request.is_disconnected():
            if not session_is_active():
                yield auth_error_event()
                break
            if session_type == "phone":
                with PHONE_DASHBOARD_SETTINGS_LOCK:
                    current_revision = {
                        "instance_id": SERVER_INSTANCE_ID,
                        "generation": SERVER_INSTANCE_STARTED_AT,
                        "revision": PHONE_DASHBOARD_SETTINGS_REVISION,
                    }
                if current_revision != last_phone_dashboard_revision:
                    settings, revision = await asyncio.to_thread(read_phone_dashboard_settings_snapshot)
                    if not session_is_active():
                        yield auth_error_event()
                        break
                    if revision != last_phone_dashboard_revision:
                        dashboard_payload = json.dumps(
                            {**settings, "revision": revision},
                            separators=(",", ":"),
                            ensure_ascii=False,
                        )
                        yield f"event: phone-dashboard\ndata: {dashboard_payload}\n\n"
                        last_phone_dashboard_revision = revision
            try:
                snapshot = await asyncio.to_thread(get_live_status, player_id)
                if not session_is_active():
                    yield auth_error_event()
                    break
                media = snapshot.get("media") or {}
                media_track = (
                    media.get("title", ""),
                    media.get("artist", ""),
                    media.get("source", ""),
                )
                if media_track != last_media_track:
                    last_media_track = media_track
                    last_artwork = None
                artwork = media.get("artwork") or ""
                if artwork:
                    if artwork == last_artwork:
                        # Playback position changes frequently. Avoid retransmitting
                        # the same embedded album image with every status event.
                        media["artwork"] = ""
                    else:
                        last_artwork = artwork
                for key in ("media_players", "active_media_player", "active_app", "volumes"):
                    value = snapshot.get(key)
                    if key in last_auxiliary and value == last_auxiliary[key]:
                        snapshot.pop(key, None)
                    else:
                        last_auxiliary[key] = copy.deepcopy(value)
                payload = json.dumps(snapshot, separators=(",", ":"), ensure_ascii=False)
                if payload != last_payload:
                    yield f"event: status\ndata: {payload}\n\n"
                    last_payload = payload
                else:
                    yield ": keep-alive\n\n"
            except Exception as error:
                message = json.dumps({"message": str(error)})
                yield f"event: status-error\ndata: {message}\n\n"
            await asyncio.sleep(1)

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )



@app.get("/api/spotify/status", dependencies=[Depends(require_token)])
def spotify_connection_status():
    return {"configured": bool(SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET), "connected": bool(spotify_token_row())}


@app.post("/api/spotify/connect", dependencies=[Depends(require_token)])
def spotify_connect_url():
    if not SPOTIFY_CLIENT_ID or not SPOTIFY_CLIENT_SECRET:
        raise HTTPException(status_code=503, detail="Set PULSEDECK_SPOTIFY_CLIENT_ID and PULSEDECK_SPOTIFY_CLIENT_SECRET first")
    state = secrets.token_urlsafe(32)
    with SPOTIFY_LOCK:
        now = time.time()
        SPOTIFY_OAUTH_STATES.clear()
        SPOTIFY_OAUTH_STATES[state] = now + 600
    query = urllib.parse.urlencode({
        "client_id": SPOTIFY_CLIENT_ID,
        "response_type": "code",
        "redirect_uri": SPOTIFY_REDIRECT_URI,
        "scope": SPOTIFY_SCOPES,
        "state": state,
    })
    return {"url": f"https://accounts.spotify.com/authorize?{query}"}


def spotify_frontend_redirect(result: str):
    base = FRONTEND_PUBLIC_URL or ""
    return RedirectResponse(url=f"{base}/?spotify={urllib.parse.quote(result)}", status_code=303)


@app.get("/api/spotify/callback")
def spotify_oauth_callback(code: str = "", state: str = "", error: str = ""):
    with SPOTIFY_LOCK:
        expires_at = SPOTIFY_OAUTH_STATES.pop(state, 0)
    if not state or expires_at < time.time():
        return spotify_frontend_redirect("failed")
    if error or not code:
        return spotify_frontend_redirect("denied")
    encoded = base64.b64encode(f"{SPOTIFY_CLIENT_ID}:{SPOTIFY_CLIENT_SECRET}".encode()).decode()
    request = urllib.request.Request(
        "https://accounts.spotify.com/api/token",
        data=urllib.parse.urlencode({
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": SPOTIFY_REDIRECT_URI,
        }).encode(),
        headers={"Authorization": f"Basic {encoded}", "Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            payload = json.loads(response.read().decode("utf-8"))
        spotify_save_tokens(payload)
    except Exception as exc:
        print(f"Spotify authorization failed: {exc}")
        return spotify_frontend_redirect("failed")
    return spotify_frontend_redirect("connected")


@app.post("/api/spotify/disconnect", dependencies=[Depends(require_token)])
def spotify_disconnect():
    with auth_db() as connection:
        connection.execute("DELETE FROM spotify_credentials WHERE id = 1")
    return {"status": "ok"}


SPORTS_FOOTBALL_LEAGUES = {
    "eng.1", "esp.1", "ger.1", "ita.1", "fra.1", "uefa.champions",
    "usa.1", "fifa.world", "uefa.europa", "ind.1",
}
SPORTS_CACHE = {}


def normalized_football_score(competitor):
    score = competitor.get("score")
    if isinstance(score, dict):
        return score.get("displayValue") or score.get("value") or "\u2014"
    return score if score is not None else "\u2014"



def fetch_sports_json(url: str, cache_key: str, ttl: int = 60):
    cached = SPORTS_CACHE.get(cache_key)
    now = time.monotonic()
    if cached and cached[0] > now:
        return cached[1]
    try:
        request = urllib.request.Request(
            url,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
                "Accept": "application/json",
                "Referer": "https://www.espncricinfo.com/" if "espncricinfo.com" in url else "https://www.espn.com/",
            },
        )
        with urllib.request.urlopen(request, timeout=5.0) as response:
            data = json.loads(response.read().decode("utf-8"))
        if len(SPORTS_CACHE) >= 40:
            SPORTS_CACHE.pop(next(iter(SPORTS_CACHE)))
        SPORTS_CACHE[cache_key] = (now + ttl, data)
        return data
    except Exception as exc:
        if cached:
            return cached[1]
        raise HTTPException(status_code=502, detail="Sports scores are temporarily unavailable") from exc


@app.get("/api/sports/football/teams", dependencies=[Depends(require_token)])
def get_football_teams(league: str):
    if league not in SPORTS_FOOTBALL_LEAGUES:
        raise HTTPException(status_code=422, detail="Choose a supported football league")
    url = f"https://site.api.espn.com/apis/site/v2/sports/soccer/{league}/teams?limit=1000"
    data = fetch_sports_json(url, f"football-teams:{league}", ttl=86400)
    teams = []
    for sport in data.get("sports", []):
        for league_data in sport.get("leagues", []):
            for entry in league_data.get("teams", []):
                team = entry.get("team", {})
                if team.get("id") and team.get("displayName"):
                    teams.append({"id": str(team["id"]), "name": team["displayName"]})
    teams.sort(key=lambda team: team["name"].casefold())
    return {"teams": teams}


@app.get("/api/sports/football/score", dependencies=[Depends(require_token)])
def get_football_score(league: str, team: str):
    if league not in SPORTS_FOOTBALL_LEAGUES or not team.isdecimal():
        raise HTTPException(status_code=422, detail="Choose a supported football team")
    def normalize_event(event):
        competition = (event.get("competitions") or [{}])[0]
        competitors = competition.get("competitors", [])
        if not any(str(item.get("id")) == team for item in competitors):
            return None
        status = competition.get("status", {}).get("type", {})
        return {
            "id": str(event.get("id", "")),
            "name": event.get("shortName") or event.get("name", ""),
            "date": event.get("date"),
            "status": status.get("shortDetail") or status.get("detail") or "Scheduled",
            "state": status.get("state", "pre"),
            "teams": [{
                "id": str(item.get("id", "")),
                "name": item.get("team", {}).get("shortDisplayName") or item.get("team", {}).get("displayName", ""),
                "score": "" if status.get("state") == "pre" else normalized_football_score(item),
                "logo": item.get("team", {}).get("logo") or f"https://a.espncdn.com/i/teamlogos/soccer/500/{item.get('id', '')}.png",
                "homeAway": item.get("homeAway", ""),
            } for item in competitors],
            "url": f"https://www.espn.com/soccer/match/_/gameId/{event.get('id', '')}",
        }

    schedule_url = f"https://site.api.espn.com/apis/site/v2/sports/soccer/{league}/teams/{team}/schedule"
    schedule = fetch_sports_json(schedule_url, f"football-schedule:{league}:{team}", ttl=300)
    matches = [match for event in schedule.get("events", []) if (match := normalize_event(event))]
    live = sorted((item for item in matches if item["state"] == "in"), key=lambda item: item.get("date") or "")
    today = time.strftime("%Y-%m-%d", time.gmtime())
    upcoming = sorted((item for item in matches if item["state"] == "pre" and (item.get("date") or "") >= today), key=lambda item: item.get("date") or "")
    if not live and not upcoming:
        for day_offset in range(0, 31):
            date = time.strftime("%Y%m%d", time.gmtime(time.time() + day_offset * 86400))
            url = f"https://site.api.espn.com/apis/site/v2/sports/soccer/{league}/scoreboard?dates={date}"
            scoreboard = fetch_sports_json(url, f"football-scoreboard:{league}:{date}", ttl=120)
            future_matches = [match for event in scoreboard.get("events", []) if (match := normalize_event(event)) and match["state"] in {"in", "pre"}]
            if future_matches:
                live = sorted((item for item in future_matches if item["state"] == "in"), key=lambda item: item.get("date") or "")
                upcoming = sorted((item for item in future_matches if item["state"] == "pre"), key=lambda item: item.get("date") or "")
                break
    matches = live + upcoming
    return {"matches": matches[:3], "updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}


@app.get("/api/sports/cricket/score", dependencies=[Depends(require_token)])
def get_cricket_score(team: str):
    if not team or len(team) > 80:
        raise HTTPException(status_code=422, detail="Choose a cricket team")
    url = "https://site.api.espn.com/apis/personalized/v2/scoreboard/header?sport=cricket&region=in&tz=Asia%2FCalcutta"
    data = fetch_sports_json(url, "cricket-scoreboard-header", ttl=60)
    needle = team.casefold()
    matches = []
    for sport in data.get("sports", []):
        for league in sport.get("leagues", []):
            for event in league.get("events", []):
                competitors = event.get("competitors", [])
                if not any(needle in str(item.get("displayName", "")).casefold() for item in competitors):
                    continue
                state = str(event.get("status", "")).casefold()
                full_status = event.get("fullStatus") or {}
                score_rows = [{
                    "name": item.get("displayName") or item.get("name", ""),
                    "score": "" if state == "pre" else str(item.get("score", "")),
                    "logo": item.get("logo", ""),
                } for item in competitors]
                matches.append({
                    "id": str(event.get("id", "")),
                    "name": event.get("name") or event.get("shortName") or "Cricket",
                    "date": event.get("date"),
                    "status": full_status.get("longSummary") or full_status.get("summary") or event.get("summary") or state.title(),
                    "state": state,
                    "teams": score_rows,
                    "url": event.get("link", ""),
                })
    live = sorted((item for item in matches if item["state"] == "in"), key=lambda item: item.get("date") or "")
    today = time.strftime("%Y-%m-%d", time.gmtime())
    upcoming = sorted((item for item in matches if item["state"] == "pre" and (item.get("date") or "") >= today), key=lambda item: item.get("date") or "")
    return {"matches": (live + upcoming)[:3], "updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}


SHORTCUT_RECORDING_TIMEOUT_SECONDS = 20
_shortcut_recording_lock = threading.RLock()
_shortcut_recording = {
    "active": False,
    "shortcut": None,
    "cancelled": False,
    "error": None,
    "hook": None,
    "timer": None,
    "idle_timer": None,
    "pressed": set(),
    "modifiers": {},
    "current_stroke": None,
    "strokes": [],
    "force_windows_modifier": False,
    "finish_when_released": False,
}


def _recording_modifier_name(key_name, scan_code=None):
    aliases = {
        "ctrl": "ctrl", "left ctrl": "ctrl", "right ctrl": "ctrl",
        "alt": "alt", "left alt": "alt", "right alt": "alt",
        "shift": "shift", "left shift": "shift", "right shift": "shift",
        "windows": "windows", "win": "windows", "left win": "windows", "right win": "windows",
        "left windows": "windows", "right windows": "windows", "meta": "windows", "super": "windows",
    }
    if abs(scan_code or 0) in {91, 92, 57435, 57436}:
        return "windows"
    return aliases.get((key_name or "").lower())


def _finish_shortcut_recording(cancelled=False, error=None):
    with _shortcut_recording_lock:
        if not _shortcut_recording["active"]:
            return
        _shortcut_recording["active"] = False
        if cancelled:
            _shortcut_recording["cancelled"] = True
        if error:
            _shortcut_recording["error"] = error
        hook = _shortcut_recording["hook"]
        timer = _shortcut_recording["timer"]
        idle_timer = _shortcut_recording["idle_timer"]
        _shortcut_recording["hook"] = None
        _shortcut_recording["timer"] = None
        _shortcut_recording["idle_timer"] = None
        _shortcut_recording["pressed"].clear()
        _shortcut_recording["modifiers"].clear()

    if timer and timer is not threading.current_thread():
        timer.cancel()
    if idle_timer and idle_timer is not threading.current_thread():
        idle_timer.cancel()
    if hook:
        keyboard.unhook(hook)


def _finalize_shortcut_sequence():
    with _shortcut_recording_lock:
        if not _shortcut_recording["active"] or _shortcut_recording["pressed"] or not _shortcut_recording["strokes"]:
            return
        _shortcut_recording["shortcut"] = ", ".join(_shortcut_recording["strokes"])
    _finish_shortcut_recording()


def _schedule_shortcut_sequence_finish():
    timer = threading.Timer(4, _finalize_shortcut_sequence)
    timer.daemon = True
    with _shortcut_recording_lock:
        if not _shortcut_recording["active"]:
            return
        previous = _shortcut_recording["idle_timer"]
        _shortcut_recording["idle_timer"] = timer
    if previous:
        previous.cancel()
    timer.start()


def _capture_shortcut_event(event):
    finish = False
    with _shortcut_recording_lock:
        if not _shortcut_recording["active"]:
            return True

        scan_code = event.scan_code
        key_name = (event.name or "").lower()
        if event.event_type == keyboard.KEY_DOWN:
            if scan_code not in _shortcut_recording["pressed"]:
                idle_timer = _shortcut_recording["idle_timer"]
                _shortcut_recording["idle_timer"] = None
                if idle_timer:
                    idle_timer.cancel()
                _shortcut_recording["pressed"].add(scan_code)
                modifier = _recording_modifier_name(key_name, scan_code)
                if modifier:
                    _shortcut_recording["modifiers"][scan_code] = modifier
                elif key_name in {"esc", "escape"}:
                    _shortcut_recording["cancelled"] = True
                    _shortcut_recording["finish_when_released"] = True
                elif _shortcut_recording["current_stroke"] is None and not _shortcut_recording["finish_when_released"]:
                    active_modifiers = set(_shortcut_recording["modifiers"].values())
                    if _shortcut_recording["force_windows_modifier"]:
                        active_modifiers.add("windows")
                        _shortcut_recording["force_windows_modifier"] = False
                    ordered_modifiers = [name for name in ("ctrl", "alt", "shift", "windows") if name in active_modifiers]
                    candidate = "+".join((*ordered_modifiers, key_name))
                    if is_custom_shortcut(candidate):
                        _shortcut_recording["current_stroke"] = candidate
                    else:
                        _shortcut_recording["error"] = "That key cannot be used for a shortcut"
                    _shortcut_recording["finish_when_released"] = True
                elif _shortcut_recording["current_stroke"] is not None:
                    _shortcut_recording["error"] = "Press one non-modifier key per step"
                    _shortcut_recording["finish_when_released"] = True
        else:
            _shortcut_recording["pressed"].discard(scan_code)
            _shortcut_recording["modifiers"].pop(scan_code, None)
            if not _shortcut_recording["pressed"] and (_shortcut_recording["cancelled"] or _shortcut_recording["error"]):
                _shortcut_recording["current_stroke"] = None
                finish = True
            elif not _shortcut_recording["pressed"] and _shortcut_recording["current_stroke"]:
                _shortcut_recording["strokes"].append(_shortcut_recording["current_stroke"])
                _shortcut_recording["current_stroke"] = None
                _shortcut_recording["finish_when_released"] = False
                if len(_shortcut_recording["strokes"]) >= 5:
                    _shortcut_recording["shortcut"] = ", ".join(_shortcut_recording["strokes"])
                    finish = True

        if _shortcut_recording["finish_when_released"] and not _shortcut_recording["pressed"]:
            finish = True
        schedule_finish = not _shortcut_recording["pressed"] and bool(_shortcut_recording["strokes"]) and not finish

    if finish:
        threading.Timer(0.02, _finish_shortcut_recording).start()
    elif schedule_finish:
        _schedule_shortcut_sequence_finish()
    # Suppress all physical keyboard events until the chord is complete or recording ends.
    return False


def _timeout_shortcut_recording():
    _finish_shortcut_recording(cancelled=True, error="Shortcut recording timed out")


def _send_windows_shortcut_sequence(shortcut):
    class KeyboardInput(ctypes.Structure):
        _fields_ = (
            ("virtual_key", ctypes.c_ushort),
            ("scan_code", ctypes.c_ushort),
            ("flags", ctypes.c_ulong),
            ("time", ctypes.c_ulong),
            ("extra_info", ctypes.c_size_t),
        )

    class MouseInput(ctypes.Structure):
        _fields_ = (
            ("x", ctypes.c_long), ("y", ctypes.c_long),
            ("mouse_data", ctypes.c_ulong), ("flags", ctypes.c_ulong),
            ("time", ctypes.c_ulong), ("extra_info", ctypes.c_size_t),
        )

    class InputUnion(ctypes.Union):
        _fields_ = (("keyboard", KeyboardInput), ("mouse", MouseInput))

    class Input(ctypes.Structure):
        _fields_ = (("type", ctypes.c_ulong), ("payload", InputUnion))

    modifier_vks = {"ctrl": 0x11, "alt": 0x12, "shift": 0x10, "windows": 0x5B}
    key_up = 0x0002
    send_input = ctypes.windll.user32.SendInput
    send_input.argtypes = (ctypes.c_uint, ctypes.POINTER(Input), ctypes.c_int)
    send_input.restype = ctypes.c_uint

    steps = [step.strip() for step in shortcut.split(",")]
    for step_index, step in enumerate(steps):
        parts = [part.strip() for part in step.split("+")]
        modifiers = [modifier_vks[part] for part in parts[:-1]]
        key_codes = keyboard.key_to_scan_codes(parts[-1])
        key_vk = keyboard._winkeyboard.scan_code_to_vk.get(key_codes[0]) if key_codes else None
        if not key_vk:
            raise ValueError(f"No Windows virtual key found for {parts[-1]}")
        virtual_keys = [*modifiers, key_vk]
        events = (Input * (len(virtual_keys) * 2))(
            *(
                [Input(type=1, payload=InputUnion(keyboard=KeyboardInput(vk, 0, 0, 0, 0))) for vk in virtual_keys]
                + [Input(type=1, payload=InputUnion(keyboard=KeyboardInput(vk, 0, key_up, 0, 0))) for vk in reversed(virtual_keys)]
            )
        )
        sent = send_input(len(events), events, ctypes.sizeof(Input))
        if sent != len(events):
            raise OSError(f"Windows accepted {sent} of {len(events)} shortcut key events")
        if step_index < len(steps) - 1:
            time.sleep(0.15)


@app.post("/api/shortcuts/record/start", dependencies=[Depends(require_token)])
def start_shortcut_recording():
    with _shortcut_recording_lock:
        if _shortcut_recording["active"]:
            raise HTTPException(status_code=409, detail="Shortcut recording is already active")
        _shortcut_recording.update({
            "active": True,
            "shortcut": None,
            "cancelled": False,
            "error": None,
            "hook": None,
            "timer": None,
            "idle_timer": None,
            "pressed": set(),
            "modifiers": {},
            "current_stroke": None,
            "strokes": [],
            "force_windows_modifier": False,
            "finish_when_released": False,
        })
        try:
            hook = keyboard.hook(_capture_shortcut_event, suppress=True)
            timer = threading.Timer(SHORTCUT_RECORDING_TIMEOUT_SECONDS, _timeout_shortcut_recording)
            timer.daemon = True
            _shortcut_recording["hook"] = hook
            _shortcut_recording["timer"] = timer
            timer.start()
        except Exception as exc:
            _shortcut_recording["active"] = False
            _shortcut_recording["hook"] = None
            _shortcut_recording["timer"] = None
            raise HTTPException(status_code=502, detail="Could not start keyboard recording") from exc
    return {"status": "recording", "timeout_seconds": SHORTCUT_RECORDING_TIMEOUT_SECONDS}


@app.get("/api/shortcuts/record/status", dependencies=[Depends(require_token)])
def shortcut_recording_status():
    with _shortcut_recording_lock:
        return {
            "active": _shortcut_recording["active"],
            "shortcut": _shortcut_recording["shortcut"],
            "strokes": list(_shortcut_recording["strokes"]),
            "current_stroke": _shortcut_recording["current_stroke"],
            "force_windows_modifier": _shortcut_recording["force_windows_modifier"],
            "cancelled": _shortcut_recording["cancelled"],
            "error": _shortcut_recording["error"],
        }


@app.post("/api/shortcuts/record/modifier", dependencies=[Depends(require_token)])
def set_shortcut_recording_modifier(data: ShortcutRecordingModifierPayload):
    with _shortcut_recording_lock:
        if not _shortcut_recording["active"]:
            raise HTTPException(status_code=409, detail="Shortcut recording is not active")
        _shortcut_recording["force_windows_modifier"] = data.win
    return {"status": "ok", "win": data.win}


@app.post("/api/shortcuts/record/stop", dependencies=[Depends(require_token)])
def stop_shortcut_recording():
    _finish_shortcut_recording(cancelled=True)
    return {"status": "stopped"}


@app.post("/api/hotkey", dependencies=[Depends(require_token)])
def trigger_hotkey(data: HotkeyPayload):
    shortcut = data.shortcut.strip().lower()
    if shortcut not in ALLOWED_SHORTCUTS and not is_custom_shortcut(shortcut):
        raise HTTPException(status_code=422, detail="Shortcut is not allowed")
    try:
        if shortcut == "windows+l":
            if not ctypes.windll.user32.LockWorkStation():
                raise OSError("Windows could not lock the workstation")
        elif shortcut == "windows+print screen":
            import win32api
            import win32con
            import win32gui
            import win32ui

            left = win32api.GetSystemMetrics(76)  # SM_XVIRTUALSCREEN
            top = win32api.GetSystemMetrics(77)  # SM_YVIRTUALSCREEN
            width = win32api.GetSystemMetrics(78)  # SM_CXVIRTUALSCREEN
            height = win32api.GetSystemMetrics(79)  # SM_CYVIRTUALSCREEN
            if width <= 0 or height <= 0:
                raise OSError("Windows did not report a usable screen size")

            screenshot_dir = os.path.join(os.path.expanduser("~"), "Pictures", "Screenshots")
            os.makedirs(screenshot_dir, exist_ok=True)
            stamp = time.strftime("%Y%m%d-%H%M%S")
            screenshot_path = os.path.join(screenshot_dir, f"PulseDeck-{stamp}-{time.time_ns() % 1_000_000_000:09d}.bmp")
            desktop = win32gui.GetDesktopWindow()
            desktop_dc_handle = win32gui.GetWindowDC(desktop)
            screen_dc = None
            memory_dc = None
            bitmap = None
            try:
                screen_dc = win32ui.CreateDCFromHandle(desktop_dc_handle)
                memory_dc = screen_dc.CreateCompatibleDC()
                bitmap = win32ui.CreateBitmap()
                bitmap.CreateCompatibleBitmap(screen_dc, width, height)
                memory_dc.SelectObject(bitmap)
                memory_dc.BitBlt((0, 0), (width, height), screen_dc, (left, top), win32con.SRCCOPY)
                bitmap.SaveBitmapFile(memory_dc, screenshot_path)
            finally:
                if memory_dc:
                    memory_dc.DeleteDC()
                if screen_dc:
                    screen_dc.DeleteDC()
                if desktop_dc_handle:
                    win32gui.ReleaseDC(desktop, desktop_dc_handle)
                if bitmap:
                    win32gui.DeleteObject(bitmap.GetHandle())
            return {"status": "ok", "shortcut": shortcut, "screenshot": screenshot_path}
        elif [step.strip() for step in shortcut.split(",")] == ["windows+x", "u", "u"]:
            subprocess.Popen(
                ["shutdown.exe", "/s", "/t", "0"],
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            return {"status": "ok", "shortcut": shortcut, "action": "shutdown"}
        elif any("windows" in step.split("+") for step in shortcut.split(",")):
            _send_windows_shortcut_sequence(shortcut)
        else:
            keyboard.send(shortcut)
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Windows could not send the shortcut") from exc
    return {"status": "ok", "shortcut": shortcut}


@app.get("/api/apps", dependencies=[Depends(require_token)])
def list_apps(request: Request, workspace: str | None = None):
    apps = [{"id": app_id, "label": launcher["label"]} for app_id, launcher in APP_LAUNCHERS.items()]
    apps.extend({"id": app["id"], "label": app["label"]} for app in discover_start_menu_apps())
    if getattr(request.state, "session_type", None) == "phone":
        if not workspace or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", workspace):
            raise HTTPException(status_code=422, detail="Choose a valid phone workspace")
        allowed_app_ids = _phone_workspace_launcher_app_ids(workspace)
        apps = [app for app in apps if app["id"] in allowed_app_ids]
    return {"apps": apps}


def _launch_app(app_id: str):
    launcher = APP_LAUNCHERS.get(app_id)
    if not launcher:
        shortcut = next((item for item in discover_start_menu_apps() if item["id"] == app_id), None)
        if not shortcut:
            raise HTTPException(status_code=422, detail="App is not available in the Start Menu")
        try:
            os.startfile(shortcut["shortcut"])
        except OSError as exc:
            raise HTTPException(status_code=502, detail=f"Windows could not open {shortcut['label']}") from exc
        return {"status": "ok", "app_id": app_id}
    try:
        protocol = launcher.get("protocol")
        if protocol:
            os.startfile(protocol)
        else:
            executable = resolve_launcher_executable(app_id)
            if not executable:
                raise HTTPException(status_code=404, detail=f"{launcher['label']} was not found on this PC")
            subprocess.Popen([executable], close_fds=True)
    except HTTPException:
        raise
    except OSError as exc:
        raise HTTPException(status_code=502, detail=f"Windows could not open {launcher['label']}") from exc
    return {"status": "ok", "app_id": app_id}


@app.post("/api/apps/open", dependencies=[Depends(require_token)])
def open_app(data: AppLaunchPayload, request: Request):
    if getattr(request.state, "session_type", None) == "phone":
        if not data.workspace:
            raise HTTPException(status_code=422, detail="Choose a phone workspace before opening an app")
        if data.app_id not in _phone_workspace_launcher_app_ids(data.workspace):
            raise HTTPException(status_code=403, detail="This app is not enabled for the selected phone workspace")
    return _launch_app(data.app_id)


@app.post("/api/media", dependencies=[Depends(require_token)])
def trigger_media(data: MediaPayload):
    try:
        result = asyncio.run(control_active_media_session(data.action, data.position, data.player_id))
        if result is True:
            return {"status": "ok", "action": data.action, "target": "windows-media-session"}
        if result is False:
            raise HTTPException(status_code=409, detail="The active player does not support this media control")
        if result is None and data.player_id:
            raise HTTPException(status_code=409, detail="The selected Windows media player is not available")
    except HTTPException:
        raise
    except Exception:
        # Fall back to Spotify integrations only when Windows has no media session.
        if data.player_id:
            raise HTTPException(status_code=409, detail="The selected Windows media player is not available")

    try:
        if spotify_api_control(data.action, data.position):
            return {"status": "ok", "action": data.action, "target": "spotify-web-api"}
    except Exception as exc:
        print(f"Spotify Web API control failed: {exc}")
        message = str(exc)
        if "HTTP 403" in message:
            raise HTTPException(status_code=403, detail="Spotify rejected playback control. Check that your account supports Web API playback controls and PulseDeck has playback control permission.") from exc

    if data.action != "seek" and get_active_app().lower() == "spotify.exe":
        mapping = {"play_pause": "play/pause media", "next": "next track", "prev": "previous track"}
        try:
            keyboard.send(mapping[data.action])
            return {"status": "ok", "action": data.action, "target": "focused-spotify"}
        except Exception as exc:
            raise HTTPException(status_code=502, detail="Windows could not control Spotify playback") from exc
    raise HTTPException(status_code=409, detail="No controllable Windows media player is active")


@app.post("/api/volume", dependencies=[Depends(require_token)])
def adjust_volume(data: VolumePayload):
    try:
        if data.target == "master":
            set_master_volume(data.level)
        else:
            if not set_session_volume(data.target, data.level):
                raise HTTPException(status_code=404, detail="That app is no longer using audio")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Windows could not change the requested volume") from exc
    return {"status": "ok", "target": data.target, "level": data.level}


if __name__ == "__main__":
    remote_port = int(os.getenv("PHONE_API_PORT", "8002"))
    local_port = int(os.getenv("LOCAL_PORT", os.getenv("PORT", "8000")))
    private_key_pem = _PHONE_TLS_PRIVATE_KEY.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    key_file = tempfile.NamedTemporaryFile(prefix="pulsedeck-tls-", suffix=".pem", dir=AUTH_DIR, delete=False)
    key_path = key_file.name
    try:
        key_file.write(private_key_pem)
        key_file.close()
        remote_config = uvicorn.Config(
            app, host="0.0.0.0", port=remote_port,
            ssl_certfile=PHONE_TLS_CERT_PATH, ssl_keyfile=key_path,
            log_level="warning",
        )
        remote_server = uvicorn.Server(remote_config)
        remote_config.load()
    finally:
        try:
            os.unlink(key_path)
        except FileNotFoundError:
            pass

    remote_thread = threading.Thread(target=remote_server.run, name="pulsedeck-phone-api", daemon=True)
    remote_thread.start()
    try:
        uvicorn.run(app, host="127.0.0.1", port=local_port, log_level="warning")
    finally:
        remote_server.should_exit = True

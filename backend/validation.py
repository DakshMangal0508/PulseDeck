import re
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field


# Keep presets explicit and custom actions limited to one validated key chord.
ALLOWED_SHORTCUTS = {
    "alt+f10", "alt+r", "f15", "windows+print screen", "windows+l",
    "shift+m", "m", "r", "v", "ctrl+shift+c", "ctrl+shift+v",
    "ctrl+`",
    "ctrl+z", "ctrl+shift+z", "ctrl+shift+g", "ctrl+shift+p", "ctrl+s",
}

SHORTCUT_MODIFIERS = ("ctrl", "alt", "shift", "windows")
SHORTCUT_KEY_NAMES = {
    "space", "enter", "tab", "esc", "escape", "backspace", "delete", "insert",
    "home", "end", "page up", "page down", "up", "down", "left", "right",
    "print screen", "caps lock", "num lock", "scroll lock", "pause", "`",
    "-", "=", "[", "]", "\\", ";", "'", ",", ".", "/",
}


def _is_custom_shortcut_chord(chord: str) -> bool:
    parts = [part.strip().lower() for part in chord.split("+")]
    if not parts or any(not part for part in parts):
        return False
    key = parts[-1]
    modifiers = parts[:-1]
    if len(modifiers) > len(SHORTCUT_MODIFIERS) or len(set(modifiers)) != len(modifiers):
        return False
    if any(modifier not in SHORTCUT_MODIFIERS for modifier in modifiers):
        return False
    valid_key = (
        re.fullmatch(r"[a-z0-9]", key)
        or re.fullmatch(r"f(?:[1-9]|1[0-9]|2[0-4])", key)
        or key in SHORTCUT_KEY_NAMES
    )
    return bool(valid_key)


def is_custom_shortcut(shortcut: str) -> bool:
    """Accept one chord or a short comma-separated sequence of chords."""
    chords = [chord.strip() for chord in shortcut.split(",")]
    return 1 <= len(chords) <= 5 and all(_is_custom_shortcut_chord(chord) for chord in chords)


def is_single_custom_shortcut(shortcut: str) -> bool:
    return "," not in shortcut and _is_custom_shortcut_chord(shortcut)


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid")


class HotkeyPayload(Payload):
    shortcut: str = Field(min_length=1, max_length=40)
    label: str = Field(default="", max_length=80)


class ShortcutRecordingModifierPayload(Payload):
    win: bool


class AppLaunchPayload(Payload):
    app_id: str = Field(min_length=1, max_length=64)
    workspace: Optional[str] = Field(default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


class MediaPayload(Payload):
    action: Literal["play_pause", "next", "prev", "seek"]
    position: Optional[float] = Field(default=None, ge=0, le=86400, allow_inf_nan=False)
    player_id: Optional[str] = Field(default=None, max_length=256)


class ObsConfigPayload(Payload):
    host: Literal["127.0.0.1", "localhost", "::1"] = "127.0.0.1"
    port: int = Field(default=4455, ge=1, le=65535)
    password: str = Field(default="", max_length=256)
    enabled: bool = True


class ObsActionPayload(Payload):
    action: Literal["scene", "stream_start", "stream_stop", "record_start", "record_stop"]
    scene: str = Field(default="", max_length=128)
    workspace: str = Field(default="windows", min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    page_id: str = Field(default="home", min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


class HomeAssistantConfigPayload(Payload):
    base_url: str = Field(default="", max_length=512)
    token: str = Field(default="", max_length=4096)
    enabled: bool = True
    entities: list[str] = Field(default_factory=list, max_length=24)


class HomeAssistantActionPayload(Payload):
    entity_id: str = Field(min_length=3, max_length=128, pattern=r"^[a-z0-9_]+\.[a-z0-9_]+$")
    action: Literal["toggle", "on", "off", "run", "brightness", "color_temp"] = "toggle"
    brightness: int = Field(default=0, ge=0, le=100)
    color_temp_kelvin: int = Field(default=4000, ge=1500, le=10000)
    workspace: str = Field(default="windows", min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    page_id: str = Field(default="home", min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


class MqttActionDefinitionPayload(Payload):
    id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    label: str = Field(min_length=1, max_length=48)
    topic: str = Field(min_length=1, max_length=256)
    payload: str = Field(max_length=512)
    qos: Literal[0, 1] = 0


class MqttConfigPayload(Payload):
    host: str = Field(min_length=1, max_length=253)
    port: int = Field(default=1883, ge=1, le=65535)
    username: str = Field(default="", max_length=128)
    password: str = Field(default="", max_length=512)
    tls: bool = False
    enabled: bool = True
    actions: list[MqttActionDefinitionPayload] = Field(default_factory=list, max_length=16)


class MqttActionPayload(Payload):
    action_id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    workspace: str = Field(default="windows", min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    page_id: str = Field(default="home", min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


class CustomActionStepPayload(Payload):
    kind: Literal["shortcut", "app", "media"]
    shortcut: str = Field(default="", max_length=40)
    app_id: str = Field(default="", max_length=128)
    media_action: Literal["play_pause", "next", "prev"] = "play_pause"
    player_id: str = Field(default="", max_length=256)


class CustomActionDefinitionPayload(Payload):
    id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    label: str = Field(min_length=1, max_length=48)
    steps: list[CustomActionStepPayload] = Field(min_length=1, max_length=5)


class CustomActionsConfigPayload(Payload):
    workspaces: dict[str, list[CustomActionDefinitionPayload]] = Field(default_factory=dict, max_length=32)


class CustomActionRunPayload(Payload):
    action_id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    workspace: str = Field(default="windows", min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    page_id: str = Field(default="home", min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


class DiscordConfigPayload(Payload):
    enabled: bool = True
    mute_shortcut: str = Field(default="ctrl+shift+m", min_length=1, max_length=40)
    deafen_shortcut: str = Field(default="ctrl+shift+d", min_length=1, max_length=40)


class DiscordActionPayload(Payload):
    action: Literal["mute", "deafen"]
    workspace: str = Field(default="windows", min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    page_id: str = Field(default="home", min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


class VolumePayload(Payload):
    target: str = Field(min_length=1, max_length=1024)
    level: float = Field(ge=0, le=1, allow_inf_nan=False)

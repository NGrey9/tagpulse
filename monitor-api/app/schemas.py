"""Pydantic v2 request/response schemas with strict URL, SSRF & assertion validation."""

from __future__ import annotations

import ipaddress
import os
from typing import Literal
from urllib.parse import urlparse

from pydantic import BaseModel, Field, field_validator

_ALWAYS_BLOCKED_HOSTS = {
    "169.254.169.254",
    "metadata.google.internal",
    "metadata.goog",
    "metadata.azure.internal",
    "0.0.0.0",
    "::",
}


def _should_block_private_urls() -> bool:
    flag = os.environ.get("TAGPULSE_BLOCK_PRIVATE_URLS", "").strip().lower()
    env = os.environ.get("TAGPULSE_ENV", "").strip().lower()
    return flag in ("1", "true", "yes", "on") or env == "production"


def _validate_http_url(v: str, allow_empty: bool = False) -> str:
    cleaned = (v or "").strip()
    if not cleaned:
        if allow_empty:
            return ""
        raise ValueError("URL must not be empty.")
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("URL must use http:// or https:// with a valid host.")

    hostname = (parsed.hostname or "").strip().lower().rstrip(".")
    if not hostname:
        raise ValueError("URL must include a valid hostname.")

    # Always block cloud instance metadata endpoints & unspecified/link-local addresses (SSRF defense)
    if hostname in _ALWAYS_BLOCKED_HOSTS:
        raise ValueError(f"Blocked SSRF metadata/restricted host: {hostname}")

    ip_obj = None
    try:
        ip_obj = ipaddress.ip_address(hostname)
    except ValueError:
        ip_obj = None

    if ip_obj is not None:
        if ip_obj.is_link_local or ip_obj.is_unspecified:
            raise ValueError(f"Blocked link-local or unspecified IP address: {hostname}")

    # In production / strict SSRF mode, block loopback & private RFC1918/RFC4193 hosts as well
    if _should_block_private_urls():
        if hostname == "localhost" or hostname.endswith(".localhost") or hostname.endswith(".local") or hostname.endswith(".internal"):
            raise ValueError(f"Blocked private/local hostname in production mode: {hostname}")
        if ip_obj is not None and (
            ip_obj.is_private or ip_obj.is_loopback or ip_obj.is_reserved or ip_obj.is_multicast
        ):
            raise ValueError(f"Blocked private/loopback IP address in production mode: {hostname}")

    return cleaned


class AssertionsConfig(BaseModel):
    require_ga4_pageview: bool = True
    expected_ga4_id: str | None = None
    no_duplicate_ga4_pageview: bool = True
    require_consent_mode_v2: bool = True
    require_consent_default_denied: bool = False
    require_gtm: bool = False
    expected_gtm_id: str | None = None
    require_meta_pixel: bool = False
    expected_meta_pixel_id: str | None = None
    no_duplicate_meta_pixel: bool = True
    require_meta_revenue_params: bool = True
    min_health_score: int = Field(default=80, ge=0, le=100)


class MonitorCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    url: str
    schedule_interval_minutes: int = Field(default=1440, ge=15, le=10080)
    webhook_url: str = ""
    webhook_format: Literal["auto", "slack", "discord", "generic"] = "auto"
    assertions: AssertionsConfig = Field(default_factory=AssertionsConfig)
    consent_click_selector: str = Field(default="", max_length=200)
    enabled: bool = True

    @field_validator("url")
    @classmethod
    def check_url(cls, v: str) -> str:
        return _validate_http_url(v, allow_empty=False)

    @field_validator("webhook_url")
    @classmethod
    def check_webhook_url(cls, v: str) -> str:
        return _validate_http_url(v, allow_empty=True)


class MonitorUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    url: str | None = None
    schedule_interval_minutes: int | None = Field(default=None, ge=15, le=10080)
    webhook_url: str | None = None
    webhook_format: Literal["auto", "slack", "discord", "generic"] | None = None
    assertions: AssertionsConfig | None = None
    consent_click_selector: str | None = Field(default=None, max_length=200)
    enabled: bool | None = None

    @field_validator("url")
    @classmethod
    def check_url(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _validate_http_url(v, allow_empty=False)

    @field_validator("webhook_url")
    @classmethod
    def check_webhook_url(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return _validate_http_url(v, allow_empty=True)


class InstantAuditRequest(BaseModel):
    url: str
    consent_click_selector: str = Field(default="", max_length=200)
    assertions: AssertionsConfig | None = None

    @field_validator("url")
    @classmethod
    def check_url(cls, v: str) -> str:
        return _validate_http_url(v, allow_empty=False)

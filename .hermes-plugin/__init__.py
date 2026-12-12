"""Stop That Shit Hermes Agent native plugin.

The plugin is a thin, fail-open Python host adapter.  Policy remains in the
self-contained generated Node runtime next to this file; this module only
translates Hermes hook keyword arguments to the existing envelope protocol.
"""

from __future__ import annotations

import json
import os
import subprocess
from collections import OrderedDict
from hashlib import sha256
from pathlib import Path
from threading import Lock
from time import monotonic
from typing import Any, NamedTuple

_PLUGIN_ROOT = Path(__file__).resolve().parent
_RUNTIME = _PLUGIN_ROOT / "runtime" / "stop-that-shit.cjs"
_TIMEOUT_SECONDS = 2.0


def _hermes_home() -> str:
    return os.environ.get("HERMES_HOME") or str(Path.home() / ".hermes")


def _invoke(envelope: dict[str, Any]) -> dict[str, Any] | None:
    """Run the bundled runtime and return its structured response, fail-open."""
    try:
        completed = subprocess.run(
            ["node", str(_RUNTIME)],
            input=json.dumps(envelope) + "\n",
            encoding="utf-8",
            capture_output=True,
            timeout=_TIMEOUT_SECONDS,
            cwd=str(_PLUGIN_ROOT),
            env={**os.environ, "HERMES_HOME": _hermes_home()},
            check=False,
        )
        if completed.returncode != 0 or not completed.stdout.strip():
            return None
        result = json.loads(completed.stdout)
        return result if isinstance(result, dict) else None
    except (OSError, subprocess.SubprocessError, ValueError, TypeError):
        return None


# A queued event loses Telegram's SDK object (including quote/code entities).
# Match its digest at ingress, admission and execution, even in concurrent chats.
# Pre-dispatch is BEFORE authorization. Neither of the first two callbacks
# applies permissions, returns a handler result or retains a message body.
_pending: OrderedDict = OrderedDict()
_pending_lock = Lock()
_ROUTE_FIELDS = ("profile", "chat_type", "chat_id", "thread_id", "user_id", "message_id")


class _TelegramReceipt(NamedTuple):
    update_id: int
    digest: bytes
    prefix: str


def _exchange(key, value=None):
    with _pending_lock:
        now = monotonic()
        while _pending and next(iter(_pending.values()))[0] <= now:
            _pending.popitem(last=False)
        previous = _pending.pop(key, None)
        if value is not None:
            _pending[key] = (now + 300, value)
            if len(_pending) > 128:
                _pending.popitem(last=False)
        return previous[1] if previous else None


def _route(source):
    return tuple(str(source.get(field) or "") for field in _ROUTE_FIELDS)


def _telegram_event(event):
    if not event:
        return False
    source = event.source
    return (source.platform.value == "telegram" and source.chat_type in ("group", "dm")
            and isinstance(event.platform_update_id, int) and not source.is_bot
            and not event.internal and event.allow_gateway_control
            and not event.inherit_channel_pin and not event.edit_revision and not event.turn_origin()
            and event.message_type.value == "text" and isinstance(event.text, str)
            and event.user_id == source.user_id and event.message_id == source.message_id)


def _telegram_dispatch(event, **kwargs):
    raw = getattr(event, "raw_message", None)
    author = getattr(raw, "from_user", None)
    if (not author or not _telegram_event(event) or author.is_bot or not author.id
            or not raw.message_id or not isinstance(raw.text, str) or not event.text):
        return
    source = event.source
    if source.chat_type == "group" and not event.text.lstrip().lower().startswith("$stop-that-shit"):
        return
    if any(getattr(raw, field, None) for field in
           ("sender_chat", "via_bot", "forward_origin", "forward_date", "edit_date")):
        return
    # Native quotes and code can look like bare text. A reply's quoted message
    # is separate and is never inspected.
    if any(entity.type in ("blockquote", "expandable_blockquote", "pre", "code")
           for entity in raw.entities):
        return
    # Plain replies may carry an anchor, while a forum's General topic is 1.
    forum = bool(raw.chat.is_forum)
    thread = (raw.message_thread_id or (1 if forum else "")) if forum or raw.is_topic_message else ""
    if (source.chat_id != str(raw.chat.id) or (source.thread_id or "") != str(thread)
            or source.user_id != str(author.id) or source.message_id != str(raw.message_id)):
        return
    # Telegram trigger cleanup may strip whitespace. Keep the exact indentation
    # so only the shared parser decides whether a line is a code example.
    if raw.text != event.text and raw.text.strip() != event.text:
        return
    prefix = raw.text[:len(raw.text) - len(raw.text.lstrip())] if raw.text != event.text else ""
    receipt = _TelegramReceipt(event.platform_update_id, sha256(event.text.encode()).digest(), prefix)
    _exchange(_route(source.to_dict()), receipt)


def _telegram_admitted(platform, session_key, source, message_id, text, **kwargs):
    if (platform != "telegram" or source.get("platform") != platform or not session_key
            or not message_id or message_id != source.get("message_id") or not isinstance(text, str)):
        return
    route = _route(source)
    receipt = _exchange(route)
    if receipt and receipt.digest == sha256(text.encode()).digest():
        _exchange((session_key, route), receipt)


def _telegram_text(kwargs):
    # Hermes 0.23.5 binds the actual executing event in this ContextVar. If
    # unavailable, never substitute process environment or a rendered prompt.
    try:
        from gateway.session_context import _SESSION_TURN_EVENT, bound_session_env, bound_turn_origin
    except ImportError:
        return None

    def current(key):
        return bound_session_env("HERMES_SESSION_" + key.upper())

    event = _SESSION_TURN_EVENT.get()
    if (not _telegram_event(event) or bound_turn_origin() or current("platform") != "telegram"
            or not current("id") or current("id") != kwargs.get("session_id")
            or not current("key") or not kwargs.get("turn_id") or not current("user_id")
            or current("user_id") != kwargs.get("sender_id") or current("actor_id") != current("user_id")):
        return None
    route = _route(event.source.to_dict())
    if route != tuple(current(field) for field in _ROUTE_FIELDS):
        return None
    receipt = _exchange((current("key"), route))
    if (receipt and receipt.update_id == event.platform_update_id
            and receipt.digest == sha256(event.text.encode()).digest()):
        return receipt.prefix + event.text
    return None


def _prompt(**kwargs: Any) -> dict[str, Any] | None:
    is_subagent = any(kwargs.get(key) for key in (
        "parent_session_id", "parent_turn_id", "parent_subagent_id", "subagent_id", "is_subagent"
    ))
    synthetic = bool(kwargs.get("synthetic") or kwargs.get("is_synthetic"))
    text = kwargs.get("user_message", "")
    if kwargs.get("platform") == "telegram":
        text = None if is_subagent or synthetic else _telegram_text(kwargs)
        if text is None:
            return None
    result = _invoke({
        "hook_event_name": "pre_llm_call",
        "session_id": kwargs.get("session_id", ""),
        "model": kwargs.get("model"),
        "extra": {
            "user_message": text,
            "turn_id": kwargs.get("turn_id"),
            "platform": kwargs.get("platform"),
            "is_subagent": is_subagent,
            "synthetic": synthetic,
            "model": kwargs.get("model"),
        },
    })
    return result if result and result.get("context") else None


def _tool(**kwargs: Any) -> dict[str, Any] | None:
    result = _invoke({
        "hook_event_name": "pre_tool_call",
        "session_id": kwargs.get("session_id", ""),
        "tool_call_id": kwargs.get("tool_call_id"),
        "tool_name": kwargs.get("tool_name"),
        "tool_input": kwargs.get("args") or {},
        "cwd": kwargs.get("cwd"),
        "extra": {
            "tool_call_id": kwargs.get("tool_call_id"),
            "turn_id": kwargs.get("turn_id"),
            "user_message": kwargs.get("user_message", ""),
            "async_launched": kwargs.get("async_launched", kwargs.get("asyncLaunched")),
            "run_in_background": kwargs.get("run_in_background", kwargs.get("runInBackground")),
        },
    })
    return result if result and result.get("action") == "block" else None


def _post_tool(**kwargs: Any) -> None:
    if kwargs.get("tool_name") != "delegate_task":
        return
    _invoke({
        "hook_event_name": "post_tool_call",
        "session_id": kwargs.get("session_id", ""),
        "tool_call_id": kwargs.get("tool_call_id"),
        "tool_name": kwargs.get("tool_name"),
        "tool_input": kwargs.get("args") or {},
        "cwd": kwargs.get("cwd"),
        "extra": {
            "tool_call_id": kwargs.get("tool_call_id"),
            "turn_id": kwargs.get("turn_id"),
            "task_id": kwargs.get("task_id"),
            "result": kwargs.get("result"),
            "duration_ms": kwargs.get("duration_ms"),
            "status": kwargs.get("status"),
            "error_type": kwargs.get("error_type"),
            "error_message": kwargs.get("error_message"),
            "async_launched": kwargs.get("async_launched", kwargs.get("asyncLaunched")),
            "run_in_background": kwargs.get("run_in_background", kwargs.get("runInBackground")),
        },
    })


def _subagent_start(**kwargs: Any) -> None:
    _invoke({
        "hook_event_name": "subagent_start",
        "session_id": kwargs.get("parent_session_id") or kwargs.get("session_id", ""),
        "extra": {
            "parent_session_id": kwargs.get("parent_session_id"),
            "parent_turn_id": kwargs.get("parent_turn_id"),
            "parent_subagent_id": kwargs.get("parent_subagent_id"),
            "child_session_id": kwargs.get("child_session_id"),
            "child_subagent_id": kwargs.get("child_subagent_id"),
            "child_role": kwargs.get("child_role"),
            "child_goal": kwargs.get("child_goal"),
            "reservation_id": kwargs.get("reservation_id"),
        },
    })


def _subagent_stop(**kwargs: Any) -> None:
    _invoke({
        "hook_event_name": "subagent_stop",
        "session_id": kwargs.get("parent_session_id") or kwargs.get("session_id", ""),
        "extra": {
            "parent_session_id": kwargs.get("parent_session_id"),
            "parent_turn_id": kwargs.get("parent_turn_id"),
            "child_session_id": kwargs.get("child_session_id"),
            "child_subagent_id": kwargs.get("child_subagent_id"),
            "child_role": kwargs.get("child_role"),
            "child_summary": kwargs.get("child_summary"),
            "child_status": kwargs.get("child_status"),
            "duration_ms": kwargs.get("duration_ms"),
        },
    })


def _session_end(**kwargs: Any) -> None:
    _invoke({
        "hook_event_name": "on_session_end",
        "session_id": kwargs.get("session_id", ""),
        "extra": {
            "completed": kwargs.get("completed"),
            "interrupted": kwargs.get("interrupted"),
            "model": kwargs.get("model"),
            "platform": kwargs.get("platform"),
        },
    })


def register(ctx) -> None:
    """Register the Hermes policy and lifecycle hooks."""
    ctx.register_hook("pre_llm_call", _prompt)
    ctx.register_hook("pre_tool_call", _tool)
    ctx.register_hook("post_tool_call", _post_tool)
    ctx.register_hook("subagent_start", _subagent_start)
    ctx.register_hook("subagent_stop", _subagent_stop)
    ctx.register_hook("on_session_end", _session_end)
    try:
        from hermes_cli.plugins import VALID_HOOKS
    except ImportError:
        return
    if {"pre_gateway_dispatch", "post_gateway_admission"}.issubset(VALID_HOOKS):
        ctx.register_hook("pre_gateway_dispatch", _telegram_dispatch)
        ctx.register_hook("post_gateway_admission", _telegram_admitted)

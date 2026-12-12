"""Exercise the packaged callbacks with synthetic Hermes and Telegram fields."""
import importlib.util
import json
import os
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace as Obj

entry = os.environ["STS_PLUGIN_ENTRY"]
spec = importlib.util.spec_from_file_location("sts_plugin", entry)
plugin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugin)
hooks, bound = {}, {}
for package in ("hermes_cli", "gateway"):
    sys.modules[package] = ModuleType(package)
sys.modules["hermes_cli.plugins"] = Obj(VALID_HOOKS={"pre_gateway_dispatch", "post_gateway_admission"})
sys.modules["gateway.session_context"] = Obj(
    bound_session_env=lambda key: bound.get(key.removeprefix("HERMES_SESSION_"), ""),
    bound_turn_origin=lambda: bound.get("ORIGIN"),
    _SESSION_TURN_EVENT=Obj(get=lambda: bound.get("EVENT")),
)
events = {}
plugin.register(Obj(register_hook=hooks.__setitem__))
review = "$stop-that-shit review"
change = "$stop-that-shit change"


def incoming(number, text=change, topic="7", **raw):
    bound.clear()
    source = dict(platform="telegram", chat_type="group", chat_id="-10", thread_id=topic,
                  user_id="5", message_id=str(number), profile="work")
    telegram = Obj(text=text, message_id=number, chat=Obj(id=-10, is_forum=bool(topic)),
                   is_topic_message=bool(topic), message_thread_id=int(topic) if topic else None,
                   from_user=Obj(id=5, is_bot=False), entities=())
    vars(telegram).update(raw)
    event = Obj(source=Obj(**{**source, "platform": Obj(value="telegram")}, is_bot=False,
                          to_dict=lambda: dict(source)),
                raw_message=telegram, text=text.strip(), user_id="5", message_type=Obj(value="text"),
                message_id=str(number), platform_update_id=number + 1000,
                internal=False, allow_gateway_control=True, edit_revision=None,
                inherit_channel_pin=False, turn_origin=lambda: bound.get("ORIGIN"))
    assert hooks["pre_gateway_dispatch"](event=event) is None
    events[str(number)] = event
    return dict(platform="telegram", session_key="route-" + topic, source=source,
                message_id=str(number), text=event.text)


def admit(fields):
    assert hooks["post_gateway_admission"](**fields) is None


def prompt(fields, override=None, **kw):
    bound.clear()
    bound.update({k.upper(): v for k, v in fields["source"].items()})
    bound.update(ID="native", KEY=fields["session_key"], ACTOR_ID="5")
    bound.update(EVENT=events[fields["message_id"]])
    bound.update(override or {})
    inputs = dict(session_id="native", sender_id="5", turn_id="t" + fields["message_id"],
                  platform="telegram", user_message="[Tester] " + fields["text"])
    inputs.update(kw)
    return hooks["pre_llm_call"](**inputs)


def blocked():
    verdict = hooks["pre_tool_call"](session_id="native", tool_name="write_file",
                                     args={"path": "test.txt", "content": "a"})
    return verdict is not None and verdict["action"] == "block"


def saved():
    file, = (Path(os.environ["HERMES_HOME"]) / "stop-that-shit" / "sessions").glob("*.json")
    return json.loads(file.read_bytes())["contract"]


first = incoming(1, review, topic="")
admit(first)
assert "mode=review" in prompt(first, user_message=change + "\n[New message]\n[Tester] " + review)["context"]
assert blocked()
previous = saved()
# No callback before admission, no admission, a rewrite, and a delivery to a
# different sender, route or turn must never make enriched text authoritative.
pending = incoming(2)
prompt(pending, user_message=change)
admit(dict(pending, message_id="3"))
prompt(pending)
rewrite = incoming(4, "Example")
admit(dict(rewrite, text=change))
prompt(rewrite, user_message=change)
assert saved() == previous
for n, changes in enumerate([{"message_id": "999"}, {"user_id": "123"}, {"internal": True},
                             {"platform_update_id": 888}, {"edit_revision": "updated"},
                             {"allow_gateway_control": False}, {"text": "Inspect"}], 60):
    turn = incoming(n)
    admit(turn)
    vars(events[str(n)]).update(changes)
    prompt(turn)
    assert saved() == previous, changes
for n, wrong in enumerate([{"ID": "other"}, {"KEY": "other"}, {"PLATFORM": "cli"}, {"CHAT_ID": "-11"},
                           {"THREAD_ID": "6"}, {"USER_ID": "4"}, {"ACTOR_ID": ""}, {"PROFILE": "other"},
                           {"ORIGIN": "process_notification"}, {"MESSAGE_ID": "99"}], 5):
    turn = incoming(n)
    admit(turn)
    prompt(turn, wrong, user_message=change)
    assert saved() == previous, wrong
for n, options in enumerate([{"sender_id": "6"}, {"parent_session_id": "parent"}, {"synthetic": True},
                             {"platform": ""}, {"platform": "cli"}, {"platform": None}], 20):
    turn = incoming(n)
    admit(turn)
    prompt(turn, user_message=change, **options)
    assert saved() == previous, options
for n, options in enumerate([{"forward_origin": object()}, {"sender_chat": object()}, {"via_bot": object()},
                             {"from_user": Obj(id=5, is_bot=True)}, {"message_thread_id": 8},
                             {"entities": (Obj(type="blockquote", offset=0, length=len(change)),)},
                             {"entities": (Obj(type="code", offset=0, length=len(change)),)}], 30):
    turn = incoming(n, **options)
    admit(turn)
    prompt(turn, user_message=change)
    assert saved() == previous, options
for n, text in enumerate(["See below\n" + change, "[Tester] " + change, "> " + change, "    " + change,
                          "Implement the fix.", "Please apply the patch.", "修复文件。",
                          "```\n" + change + "\n```", "Inspect", "$stop-that-shit new change"], 40):
    turn = incoming(n, text)
    admit(turn)
    prompt(turn)
    assert saved() == previous, text
assert blocked()
# Unconsumed messages cannot be reused after a long queue delay.
clock = [plugin.monotonic()]
plugin.monotonic = lambda: clock[0]
old = incoming(90)
admit(old)
clock[0] += 301
prompt(old)
assert blocked()
# Two turns can be in flight. Consume by identity, including Telegram's
# topic and message number, with no fallback to the most recent arrival.
readonly = incoming(50, review)
writable = incoming(51, "\n" + change + " -- edit")
admit(writable)
admit(readonly)
events["51"].raw_message = None  # The Gateway queue serializes the normalized event.
assert "mode=change" in prompt(writable)["context"]
assert not blocked()
assert "mode=review" in prompt(readonly)["context"]
prompt(writable, user_message=change)
assert blocked()


def command(n, text, **raw):
    turn = incoming(n, text, **raw)
    admit(turn)
    return prompt(turn)


for n, text in enumerate(["Review only.", "Please do not edit the files.", "只审查。"], 110):
    command(n + 10, change)
    assert not blocked()
    command(n, text)
    assert blocked(), text

# Entity offsets are UTF-16 code units. Examples after a directive head
# do not suppress a valid restriction or hide an invalid field.
for n, sep in enumerate(["\n", " -- ", ": "], 130):
    command(n + 10, change)
    head = review + sep + "Inspect 📦 "
    entity = Obj(type="code", offset=len(head.encode("utf-16-le")) // 2, length=6)
    command(n, head + "foo.py", entities=(entity,))
    assert blocked(), sep
command(150, change, entities=(Obj(type="pre", offset=16, length=5),))
assert blocked()
command(151, change)
bad = review + " unusual=1\n"
command(152, bad + "Example", entities=(Obj(type="blockquote", offset=len(bad), length=7),))
assert blocked()
command(153, change)
assert not blocked()

"""
app.py

    pip install -r requirements.txt
    python app.py -> then open http://127.0.0.1:5000

This folder should also contain:
    game_data.json
    answer_keys.json
    verify.py
    rot/
"""

import json
import os
import secrets
import threading
import re
from pathlib import Path


from flask import Flask, jsonify, request, session, render_template

from verify import verify_signature

# load game data
BASE = Path(__file__).resolve().parent

def load(name):
    return json.loads((BASE / name).read_text(encoding="utf-8"))

GAME = load("game_data.json")
KEYS = load("answer_keys.json")
FEEDBACK = load("content/feedback.json")
RULEBOOK = load("content/rulebook.json")
ONBOARDING = load("content/onboarding.json")
SHIFTS = load("content/shifts.json")["shifts"]
TOOLS = load("content/tools.json")["tools"]
TOOL_INFO = {t["id"]: t for t in TOOLS}

CONFIG, REGISTRY, LEVELS = GAME["config"], GAME["registry"], GAME["levels"]
FLOP_LIMIT = CONFIG["flop_limit"]
ENERGY_LIMIT = CONFIG["energy_limit_kj"]
RANGES = CONFIG["reference_ranges"]
LEVEL_IDS = sorted(LEVELS, key=int)

# tolerances
ENERGY_MARGIN = 0.05
RATIO_MARGIN = 0.1

# can change based on instructor preferences
REVEAL_CORRECT_REASON = False
REQUIRE_QUESTIONS = True
MIN_SHORT_ANSWER = 1
HINT_LIMIT = 4
ONBOARDING_SKIP = {"shift"}

# order used when on record has several valid reasons
REASON_ORDER = ["endorsement", "integrity", "freshness", "flop_cap", "energy_cap", "profile_mismatch", "noise_margin"]
CHECK_NAMES = {
    "endorsement": "registry",
    "integrity": "seal",
    "freshness": "counter",
    "flop_cap": "FLOP cap",
    "energy_cap": "energy cap",
    "profile_mismatch": "profile",
    "noise_margin": "noise margin",
}
# extract code from each reason
REASON_LABELS = {code: r["label"] for code, r in FEEDBACK["reasons"].items()}
WRONG_ALLOW = "Not quite. Something about this record should have been caught. Try the tools."

# --- text helpers ---
class SafeDict(dict):
    def __missing__(self, key):
        return "{" + key + "}"

def fmt(template, values):
    return template.format_map(SafeDict(values))

SUPERSCRIPT = str.maketrans("0123456789-", "\u2070\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079\u207b")

"""2.12e12 -> '2.12 x 10^12 (with actual multiplication sign and superscript)"""
def sci(n):
    if not n:
        return "0"
    mantissa, exponent = f"{n:.2e}".split("e")
    return f"{float(mantissa):g} \u00d7 10{str(int(exponent)).translate(SUPERSCRIPT)}"

def ratio_text(ratio):
    return "n/a" if ratio is None else f"{ratio / 1e9:.0f} \u00d7 10\u2079"

def strip_clock(text):
    """The briefings mention a shift timer; there is no timer yet, so drop that sentence."""
    return re.sub(r"\s*[^.]*\{shift_time\}[^.]*\.", "", text)

"""
Checks whether a record's measured performance matches its declared workload type

Param:
    record -> dictionary representing one compute record to be checked

Returns:
    dict -> information needed to evaluate the workload including:
        declared_type -> the workload type the record claims
        flops_per_kj -> the ratio of FLOPs to kJ for the record
        band -> expected FLOPs/kJ range for the declared workload type
        tolerance -> how much outside of the band the record is allowed to be
        band_with_tolerance -> expected FLOPs/kJ range with tolerance factored in
        inside -> T/F if record's FLOPs/kJ is inside the reference range for the workload
"""
def profile_of(record) -> dict:
    # measurements of chip and expected ranges for declared workload type
    measured, band = record["measured"], RANGES.get(record["declared_type"])

    # invalid
    if band is None or measured["energy_kj"] <= 0:
        return {
            "declared_type": record["declared_type"],
            "flops_per_kj": None,
            "inside": None
        }

    # FLOPs/kJ
    ratio = measured["flops"] / measured["energy_kj"]
    # either end of the reference range
    low, high = band["flops_per_kj"]
    # acceptable range
    wide = [low * (1 - RATIO_MARGIN), high * (1 + RATIO_MARGIN)]

    return {
        "declared_type": record["declared_type"],
        "flops_per_kj": ratio,
        "inside": wide[0] <= ratio <= wide[1]
    }

"""
Determines which records for every level should be allowed or blocked with reasons
    
Returns:
    dict: the analysis result including:
        endorsed -> T/F if chip is in registry
        signature_valid -> returned from verify_signature(record, entry["public_key"])
        fresh -> T/F if chip is fresh
        last_counter -> the chip's last valid counter
        owner -> owner of the chip if entry is endorsed, else None
        evidence_valid -> T/F if endorsement, signature, and counter all valid
        totals -> jobs, flops, and kJ totals for a chip owner
        profile -> returned from profile_of(record)
        valid_reasons -> why the record was blocked
        expected -> allow/block decision
"""
def analyze_all() :
    last_counter, result= {}, {}

    for level in LEVEL_IDS:
        active = set(SHIFTS[level]["reasons_unlocked"])
        totals, out = {}, {}

        for record in LEVELS[level]:
            measured = record["measured"]
            chip = measured["chip_id"]
            entry = REGISTRY.get(chip)

            # check if chip is in registry
            endorsed = entry is not None
            # verify the chip's signature
            sig_valid = verify_signature(record, entry["public_key"]) if endorsed else None
            # check chip's counter
            last = last_counter.get(chip, 0)
            fresh = (measured["counter"] > last) if endorsed else None

            # add reasons for blocked chips
            reasons = set()
            if "endorsement" in active and not endorsed:
                reasons.add("endorsement")
            if "integrity" in active and endorsed and not sig_valid:
                reasons.add("integrity")
            if "freshness" in active and endorsed and not fresh:
                reasons.add("freshness")
            trusted = endorsed and not reasons

            owner, snapshot = (entry["owner"] if endorsed else None), None
            # only count records with valid evidence
            if trusted:
                last_counter[chip] = max(last, measured["counter"])

                # chip owner's first record submission
                t = totals.setdefault(
                    entry["owner"],
                    {"jobs": 0, "flops": 0, "energy_kj": 0.0}
                )

                # update cumulative totals for owner
                t["jobs"] += 1
                if record["declared_type"] != "inference":
                    t["flops"] += measured["flops"]
                t["energy_kj"] += measured["energy_kj"]
                snapshot = dict(t)

                # check limits
                if "flop_cap" in active and t["flops"] > FLOP_LIMIT:
                    reasons.add("flop_cap")
                if "energy_cap" in active and t["energy_kj"] > ENERGY_LIMIT:
                    reasons.add("energy_cap")
                elif "noise_margin" in active and t["energy_kj"] > ENERGY_LIMIT * (1 - ENERGY_MARGIN):
                    reasons.add("noise_margin")
                if "profile_mismatch" in active and profile_of(record)["inside"] is not True:
                    reasons.add("profile_mismatch")

            # determine expected decision
            profile = profile_of(record)
            expected = "block" if reasons else "allow"
            out[record["record_id"]] = {
                "endorsed": endorsed,
                "signature_valid": sig_valid,
                "fresh": fresh,
                "last_counter": last,
                "owner": owner,
                "trusted": trusted,
                "totals": snapshot,
                "profile": profile,
                "valid_reasons": reasons,
                "expected": expected,
                "passed": ", ".join(CHECK_NAMES[c] for c in REASON_ORDER if c in active),
                "facts": {
                    "chip": chip,
                    "owner": owner or chip,
                    "counter": measured["counter"],
                    "last_counter": last,
                    "total_flops": sci(snapshot["flops"]) if snapshot else "",
                    "flop_limit": sci(FLOP_LIMIT),
                    "total_energy": f"{snapshot['energy_kj']:.2f}" if snapshot else "",
                    "energy_limit": f"{ENERGY_LIMIT} kJ",
                    "ratio": ratio_text(profile["flops_per_kj"]),
                    "type": record["declared_type"],
                }
            }
        result[level] = out
    return result

# precompute analysis
ANALYSIS = analyze_all()
RECORDS = {
    level: {record["record_id"]: record for record in records}
    for level, records in LEVELS.items()
}

QUESTIONS = {
    q["id"]: (lv, q) for lv in LEVEL_IDS if lv in SHIFTS for q in SHIFTS[lv].get("questions", [])
}

"""
Validate the questions
"""
def check_questions():
    for qid, (lv, q) in QUESTIONS.items():
        if q["type"] == "mc" and q["answer"] not in q["options"]:
            raise SystemExit(f"{qid}: answer is not one of its options")
        if q["type"] == "short" and not (q.get("model_answer") and q.get("key_points")):
            raise SystemExit(f"{qid}: a short question needs model_answer and key_points")
        if q["type"] not in ("mc", "short"):
            raise SystemExit(f"{qid}: unknown question type")

"""
Checks whether the security analysis agrees with the answer key
"""
def self_check():
    problems = []

    for level in LEVEL_IDS:
        if level not in SHIFTS:
            problems.append(f"level {level} missing from shifts.json")
            continue

        for rid, analysis in ANALYSIS[level].items():
            # expected answer
            key = KEYS.get(level, {}).get(rid)

            # check for missing answers
            if key is None:
                problems.append(f"{rid}: missing from answer_keys.json")
                continue
            elif key["verdict"] != analysis["expected"]: # compare decisions
                problems.append(
                    f"{rid}: answer key says {key['verdict']}, but the rules give {analysis['expected']} "
                    f"{sorted(analysis['valid_reasons'])}"
                )

    if problems:
        raise SystemExit("answer_keys.json and the policy in app.py disagree\n " + "\n".join(problems))

    n = sum(len(record) for record in LEVELS.values())
    print(f"Self-check ok: derived verdicts match answer_keys.json for all {n} records")

check_questions()
self_check()

# prevent multiple threads from modifying same data
LOCK = threading.RLock()
# progress for diff players
SESSIONS = {}
MAX_SESSIONS = 5000

"""
Creates a fresh progress dictionary for a new player
"""
def new_progress(onboarded=False):
    return {
        "onboarded": onboarded,
        "levels": {
            level: {"solved": {}, "attempts": []}
            for level in LEVEL_IDS
        },
        "questions": {
            lv: {} for lv in LEVEL_IDS
        },
        "hints": {}
    }

"""
Retrieve current player's progress

Returns the player's progress
"""
def current_progress():
    with LOCK:
        p = SESSIONS.get(session.get("sid"))

        # player doesn't have an existing session
        if p is None:
            if len(SESSIONS) >= MAX_SESSIONS:
                SESSIONS.pop(next(iter(SESSIONS)))
            # generate random session identifier
            sid = secrets.token_hex(16)
            # create and store new session
            p = SESSIONS[sid] = new_progress()
            session["sid"] = sid

        return p

"""
Checks whether the player has solved every record in a particular level

Params:
    p -> the user's progress
    level -> the level to check

Returns:
    bool -> True if every record solved, false if not
"""
def level_complete(p, level):
    return len(p["levels"][level]["solved"]) == len(LEVELS[level])

"""
Checks the total number of questions for a particular level

Params:
    level -> the level to check
"""
def questions_total(level):
    return len(SHIFTS[level].get("questions", []))

"""
If the level is cleared, and if REQUIRE_QUESTIONS, the levels questions are answered
"""
def level_done(p, level):
    return level_complete(p, level) and (not REQUIRE_QUESTIONS or len(p["questions"][level]) == questions_total(level))

"""
Checks whether the player has solved every record in every level

Params:
    p -> the user's progress

Returns:
    bool -> True if every record solved, false if not
"""
def all_complete(p):
    return all(level_done(p, level) for level in LEVEL_IDS)

"""
Determines if a player is allowed to unlock a particular level

Params:
    p -> the user's progress
    level -> the level to check
    
Returns:
    bool -> True if the user can unlock the level, false if not
"""
def unlocked(p, level):
    i = LEVEL_IDS.index(level)
    return i == 0 or level_done(p, LEVEL_IDS[i - 1])

"""
Creates a summary of the player's progress
"""
def progress_summary(p):
    return [
        {
            "level": level,
            "total": len(LEVELS[level]),
            "solved": len(p["levels"][level]["solved"]),
            "unlocked": unlocked(p, level),
            "complete": level_complete(p, level),
            "done": level_done(p, level),
            "questions_total": questions_total(level),
            "questions_answered": len(p["questions"][level]),
        } for level in LEVEL_IDS
    ]

# create the flask app
app = Flask(__name__, static_folder="static", static_url_path="/static")
app.secret_key = os.environ.get("SECRET_KEY") or secrets.token_hex(16)

"""
Tells browser and immediate caches not to store the API response
"""
@app.after_request
def no_cache(response):
    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response

"""
Returns errors
"""
def fail(message, status=400):
    response = jsonify(error=message)
    response.status_code = status
    return response

"""
Checks whether a player can access a level

Params:
    level -> the level to check
"""
def gate(level):
    p = current_progress()

    if level not in LEVELS:
        return None, fail("Level does not exist", 404)
    if not unlocked(p, level):
        return None, fail("Finish the previous level first", 403)
    return p, None

"""
Title, briefing, and the reasons and tools unlocked at the specified level

Params:
    level -> the level to get info about
"""
def level_metadata(level):
    s = SHIFTS[level]

    briefing = fmt(
        strip_clock(s["briefing"]),
        {
            "flop_limit": sci(FLOP_LIMIT),
            "energy_limit": f"{ENERGY_LIMIT}"
        }
    )

    tools = [{
        "id": t,
        "name": TOOL_INFO[t]["name"],
        "shows": TOOL_INFO[t]["shows"],
        "cannot_tell_you" : TOOL_INFO[t]["cannot_tell_you"],
        "optional": TOOL_INFO[t].get("optional", False)
    } for t in s["tools_unlocked"] if t not in ("record_card", "stamp")]

    reasons = [{
        "code": c,
        "label": REASON_LABELS[c]
    } for c in s["reasons_unlocked"]]

    return {
        "title": s["title"],
        "briefing": briefing,
        "tools": tools,
        "reasons": reasons,
        "allow_label": FEEDBACK["other"].get("allow_label", "All checks passed")
    }

# --- API endpoints ---

"""
Sends index.html to the browser
"""
@app.get("/")
def index():
    return render_template("index.html")

"""
Provides the frontend with the games configuration
"""
@app.get("/api/config")
def api_config():
    return jsonify(
        reasons=REASON_LABELS,
        levels=LEVEL_IDS
    )

"""
Returns the current player's progress
"""
@app.get("/api/me")
def api_me():
    p = current_progress()
    return jsonify(
        progress=progress_summary(p),
        onboarded=p["onboarded"],
        hints_left=HINT_LIMIT - len(p["hints"])
    )

"""
Reset's the player's progress
"""
@app.post("/api/reset")
def api_reset():
    with LOCK:
        sid = session.get("sid")
        if sid:
            SESSIONS[sid] = new_progress(
                onboarded=SESSIONS[sid]["onboarded"] if sid in SESSIONS else False,
            )

    return jsonify(ok=True)

"""
Retrieves the onboarding screens
"""
@app.get("/api/onboarding")
def api_onboarding():
    values = {
        "flop_limit": sci(FLOP_LIMIT),
        "energy_limit": f"{ENERGY_LIMIT}",
    }
    screens = []

    for screen in ONBOARDING["screens"]:
        if screen["id"] in ONBOARDING_SKIP:
            continue
        screen = json.loads(json.dumps(screen))
        if "body" in screen:
            screen["body"] = fmt(screen["body"], values)
        screens.append(screen)

    return jsonify(screens=screens)

@app.post("/api/onboarding/done")
def api_onboarding_done():
    current_progress()["onboarded"] = True
    return jsonify(ok=True)


"""
Retrieves rule and glossary terms up to highest unlocked level
"""
@app.get("/api/rulebook")
def api_rulebook():
    p = current_progress()

    top = max(int(level) for level in LEVEL_IDS if unlocked(p, level))

    values = {
        "flop_limit": sci(FLOP_LIMIT),
        "energy_limit": f"{ENERGY_LIMIT}",
        "energy_margin_limit": f"{ENERGY_LIMIT  * (1 - ENERGY_MARGIN):.2f}",
    }
    rules = [{
        "id": r["id"],
        "level": r["level"],
        "text": fmt(r["text"], values)
    } for r in RULEBOOK["rules"] if r["level"] <= top]

    glossary = [g for g in RULEBOOK["glossary"] if g["level"] <= top]

    return jsonify(
        rules=rules,
        glossary=glossary,
    )

def question_view(q, saved):
    item = {"id": q["id"], "type": q["type"], "points": q["points"], "refs": q["refs"], "prompt": q["prompt"]}
    if q["type"] == "mc":
        item["options"] = q["options"]
        if saved:
            item["result"] = {"choice": saved["choice"], "correct": saved["correct"], "answer": q["answer"],
                              "explanation": q["explanation"]}
    elif saved:
        item["result"] = {"text": saved["text"], "model_answer": q["model_answer"], "key_points": q["key_points"],
                          "ticked": saved["ticked"]}
    return item

"""
Retrieves the player's final results
"""
@app.get("/api/results")
def api_results():
    p = current_progress()

    if not all_complete(p):
        return fail("Finish all levels to see your results", 403)

    levels = []
    for level in LEVEL_IDS:
        L, rows = p["levels"][level], []

        for record in LEVELS[level]:
            rid = record["record_id"]
            s = L["solved"][rid]
            rows.append({
                "record_id": rid,
                "verdict": s["verdict"],
                "reason": s["reason"],
                "notes": s["notes"],
                "message": s["message"],
                "stamp": s["stamp"],
                "attempts": sum(
                    1 for x in L["attempts"] if x["record_id"] == rid
                )
            })

        questions = [question_view(q, p["questions"][level].get(q["id"]))
                     for q in SHIFTS[level].get("questions", [])]

        levels.append({
            "level": level,
            "title": SHIFTS[level]["title"],
            "records": rows,
            "questions": questions,
            "first_try": sum(
                1 for r in rows if r["attempts"] == 1
            ),
            "attempts": sum(r["attempts"] for r in rows)
        })

    every = [q for lv in levels for q in lv["questions"]]
    mc = [q for q in every if q["type"] == "mc"]
    short = [q for q in every if q["type"] == "short" and "result" in q]

    return jsonify(
        levels=levels,
        total=sum(len(x["records"]) for x in levels),
        first_try=sum(x["first_try"] for x in levels),
        attempts=sum(x["attempts"] for x in levels),
        mc_total=len(mc),
        mc_correct=sum(1 for q in mc if q.get("result", {}).get("correct")),
        short_total=sum(1 for q in every if q["type"] == "short"),
        short_answered=len(short),
        points_ticked=sum(len(q["result"]["ticked"]) for q in short),
        points_possible=sum(len(q["result"]["key_points"]) for q in short)
    )

"""
Returns information about a levels records

Params:
    lv -> the level ID
"""
@app.get("/api/level/<lv>")
def api_level(lv):
    p, err = gate(lv)
    if err:
        return err
    solved = p["levels"][lv]["solved"]
    records = []

    # builds level display information
    for rec in LEVELS[lv]:
        item = {
            "record_id": rec["record_id"],
            "measured": rec["measured"],
            "declared_type": rec["declared_type"],
            "signature": rec["signature"]
        }
        if rec["record_id"] in solved:
            item["saved"] = solved[rec["record_id"]]
        records.append(item)

    return jsonify(
        level=lv,
        records=records,
        progress=progress_summary(p),
        **level_metadata(lv)
    )

def owner_key(record):
    chip = record["measured"]["chip_id"]
    entry = REGISTRY.get(chip)
    return entry["owner"] if entry else chip

"""
Guided record gets a walkthrough built from guided_steps
"""
def hint_for(lv, rid):
    s = SHIFTS[lv]
    if rid == s.get("guided_record"):
        names = []
        for step in s["guided_steps"]:
            name = TOOL_INFO[step["tool"]]["name"]
            if step["tool"] not in ("stamp", "record_card") and name not in names:
                names.append(name)
        return "Start here: " + ", then ".join(names) + ". Then stamp your decision."
    return s["records"].get(rid, {}).get("hint", "No hint for this record")

"""
Provides the player with additional verification tools for a record

Params:
    lv -> the level ID
    rid -> the record ID
    tool -> which verification tool the player wants to use
"""
@app.get("/api/level/<lv>/record/<rid>/<tool>")
def api_tool(lv, rid, tool):
    p, err = gate(lv)
    if err:
        return err
    a = ANALYSIS[lv].get(rid)
    if a is None:
        return fail(f"Unknown record {rid!r} not in level {lv}.", 404)
    if  tool not in TOOL_INFO or tool not in SHIFTS[lv]["tools_unlocked"]:
        return fail("That tool isn't available at this level.", 403)
    record = RECORDS[lv][rid]
    m = record["measured"]

    if tool == "registry":
        return jsonify(
            chip_id=m["chip_id"],
            listed=a["endorsed"],
            owner=a["owner"],
        )
    if tool == "counter_ledger":
        return jsonify(
            counter=m["counter"],
            fresh=a["fresh"],
            last_counter=a["last_counter"],
        )
    if tool == "signature":
        return jsonify(
            listed=a["endorsed"],
            valid=a["signature_valid"]
        )
    if tool == "owner_tally":
        if not a["trusted"]:
            return jsonify(
                charged=False,
            )

        energy_from = TOOL_INFO["owner_tally"].get("energy_unlock_level", 1)
        return jsonify(
            charged=True,
            owner=a["owner"],
            flop_limit=FLOP_LIMIT,
            energy_limit=ENERGY_LIMIT,
            jobs=a["totals"]["jobs"],
            flops=a["totals"]["flops"],
            energy_kj=round(a["totals"]["energy_kj"], 4),
            show_energy=int(lv) >= energy_from,
            is_inference=record["declared_type"] == "inference"
        )

    if tool == "profile_gauge":
        ratio = a["profile"]["flops_per_kj"]
        bands = []

        # reference ranges
        for name, band in RANGES.items():
            low, high = band["flops_per_kj"]
            bands.append({
                "type": name,
                "low": low,
                "high": high,
                "wide_low": low * (1 - RATIO_MARGIN),
                "wide_high": high * (1 + RATIO_MARGIN),
            })

        fits = [b["type"] for b in bands if ratio is not None and b["wide_low"] <= ratio <= b["wide_high"]]

        return jsonify(
            ratio=ratio,
            declared_type=record["declared_type"],
            bands=bands,
            fits=fits,
            tolerance=RATIO_MARGIN,
            inside_declared=a["profile"]["inside"]
        )

    if tool == "case_file":
        # earlier reports from the same owner: every one in this level (what else they ran this period),
        # plus reports for the same job in earlier levels (to compare one job across periods)
        me, entries = owner_key(record), []
        for level in LEVEL_IDS:
            for other in LEVELS[level]:
                if level == lv and other["record_id"] == rid:
                    break
                om = other["measured"]
                if owner_key(other) == me and (level == lv or om["job_id"] == m["job_id"]):
                    entries.append({
                        "record_id": other["record_id"],
                        "level": level,
                        "job_id": om["job_id"],
                        "counter": om["counter"],
                        "flops": om["flops"],
                        "energy_kj": om["energy_kj"],
                        "declared_type": other["declared_type"],
                    })
            if level == lv:
                break
        entry = REGISTRY.get(m["chip_id"])
        return jsonify(
            owner=entry["owner"] if entry else None,
            chip_id=m["chip_id"],
            job_id=m["job_id"],
            entries=entries
        )

    if tool == "noise_overlay":
        if not a["trusted"]:
            return jsonify(
                charged=False
            )

        total = a["totals"]["energy_kj"]
        zone = "over" if total > ENERGY_LIMIT else "margin" if total > ENERGY_LIMIT * (1 - ENERGY_MARGIN) else "clear"

        return jsonify(
            charged=True,
            total_energy = round(total, 4),
            energy_limit=ENERGY_LIMIT,
            margin_limit = round(ENERGY_LIMIT * (1 - ENERGY_MARGIN), 4),
            zone=zone
        )

    if tool == "hint":
        key = f"{lv}:{rid}"
        with LOCK:
            # hint limit
            if key not in p["hints"]:
                if len(p["hints"]) >= HINT_LIMIT:
                    return fail(f"You've used all {HINT_LIMIT} hints.", 403)
                p["hints"][key] = hint_for(lv, rid)
            left = HINT_LIMIT - len(p["hints"])
        return jsonify(
            text=hint_for(lv, rid),
            hints_left=left
        )

"""
Returns (correct, verdict_ok, reason_ok, message) for one answer
"""
def judge(a, verdict, reason):
    expected, facts, other = a["expected"], a["facts"], FEEDBACK["other"]

    if expected == "allow":
        if verdict == "allow":
            return True, True, True, fmt(other["allow_ok"], {**facts, "passed": a["passed"]})
        return False, False, False, fmt(other["false_block"], {**facts, "passed": a["passed"]})
    if verdict == "allow":
        return False, False, False, WRONG_ALLOW
    if reason in a["valid_reasons"]:
        return True, True, True, fmt(FEEDBACK["reasons"][reason]["debrief"], facts)
    if not REVEAL_CORRECT_REASON:
        return False, True, False, "Right call, wrong reason."
    primary = min(a["valid_reasons"], key=REASON_ORDER.index)

    return False, True, False, fmt(other["wrong_reason"], {"correct": REASON_LABELS[primary],
                                                           "chosen": REASON_LABELS.get(reason, reason)})

"""
Processes the player's decision about a record
Params:
    lv -> the level ID
"""
@app.post("/api/level/<lv>/answer")
def api_answer(lv):
    # read the submitted info
    body = request.get_json(silent=True) or {}
    # extract player's answer
    rid, verdict, reason = body.get("record_id"), body.get("verdict"), body.get("reason")
    # explanation
    notes = str(body.get("notes", "")).strip()[:2000]

    with LOCK:
        p, err = gate(lv)
        if err:
            return err
        a = ANALYSIS[lv].get(rid)

        if a is None:
            return fail("Unknown record {rid!} in level {lv}.", 404)
        if verdict not in ("allow", "block"):
            return fail("Choose Allow or Block.")
        if verdict == "block" and reason not in SHIFTS[lv]["reasons_unlocked"]:
            return fail("Choose a reason for blocking.")
        if verdict == "allow":
            reason = None

        L = p["levels"][lv]
        if rid in L["solved"]:
            correct, verdict_ok, reason_ok, message = True, True, True, "Already solved."
        else:
            correct, verdict_ok, reason_ok, message = judge(a, verdict, reason)
            L["attempts"].append({
                "record_id": rid,
                "verdict": verdict,
                "reason": reason,
                "correct": correct
            })
            if correct:
                stamp = "ALLOWED" if verdict == "allow" else FEEDBACK["reasons"][reason]["stamp"]
                L["solved"][rid] = {
                    "verdict": verdict,
                    "reason": reason,
                    "notes": notes,
                    "message": message,
                    "stamp": stamp
                }

        solved = L["solved"].get(rid, {})

        return jsonify(
            correct=correct,
            verdict_correct=verdict_ok,
            reason_correct=reason_ok,
            message=message,
            stamp=solved.get("stamp"),
            level_complete=level_complete(p, lv),
            progress=progress_summary(p)
        )

"""
Multiple choice: {"choice": "b"}. Short answer: {"text": "..."}, then optionally {"ticked": [0, 2]}
"""
@app.post("/api/level/<lv>/question/<qid>")
def api_question(lv, qid):
    body = request.get_json(silent=True) or {}
    with LOCK:
        p, err = gate(lv)
        if err:
            return err
        if not level_complete(p, lv):
            return fail("Clear every record first.", 403)
        entry = QUESTIONS.get(qid)
        if entry is None or entry[0] != lv:
            return fail(f"Unknown question {qid!r} in level {lv}.", 404)
        q, answers = entry[1], p["questions"][lv]
        saved = answers.get(qid)

        if q["type"] == "mc":
            if saved is None:                                  # one attempt, then it's locked
                choice = body.get("choice")
                if choice not in q["options"]:
                    return fail("Choose one of the options.")
                saved = answers[qid] = {"choice": choice, "correct": choice == q["answer"]}
        else:
            if saved is None:
                text = str(body.get("text", "")).strip()[:3000]
                if len(text) < MIN_SHORT_ANSWER:
                    return fail("Write a sentence or two first, then check it against the model answer.")
                saved = answers[qid] = {"text": text, "ticked": []}
            elif "ticked" in body:                             # the self-check boxes stay editable
                n = len(q["key_points"])
                saved["ticked"] = sorted({i for i in body["ticked"] if isinstance(i, int) and 0 <= i < n})

        return jsonify(question=question_view(q, saved), progress=progress_summary(p))

@app.get("/api/level/<lv>/questions")
def api_questions(lv):
    p, err = gate(lv)
    if err:
        return err
    if not level_complete(p, lv):
        return fail("Clear every record first.", 403)

    saved = p["questions"][lv]

    return jsonify(
        questions=[
            question_view(q, saved.get(q["id"]))
            for q in SHIFTS[lv].get("questions", [])
        ]
    )

if __name__ == "__main__":
    app.run(
        host=os.environ.get("HOST", "127.0.0.1"),
        port=int(os.environ.get("PORT", "5000"))
    )
# The Compliance Bouncer

**Play it:** https://compliance-bouncer.onrender.com

An inspection game about hardware-rooted trust. Students play a compliance officer at a data center. Each AI job
arrives as a report sealed by the chip that ran it, and the student decides whether to allow it or block it, and why.

The lesson every level builds toward: **a valid signature proves where numbers came from and that they weren't
changed. It doesn't prove that unsigned claims are true, or that the meter saw all the work.**

## Levels

| Level | The question | Students learn | Attacks |
| --- | --- | --- | --- |
| 1 | Can I trust where this came from? | Endorsement, integrity | Edited after signing; unregistered chip |
| 2 | Have I seen this before? Who is paying? | Freshness; charging the registered owner | Replayed reports; one run split into small jobs |
| 3 | Is the claim true? | Unsigned claims; limits of measurement | Disguised workload type; work the FLOP meter missed |
| 4 | How sure do I need to be? | Noise and tolerance | Borderline jobs, plus every earlier attack |

## How it plays

1. A short intro explains the job, what a record contains, and the three trust checks.
2. Each level shows its records with inspection tools: registry, signature, owner tally and case file from Level 1,
   then the counter ledger (Level 2), profile gauge (Level 3) and noise overlay (Level 4).
3. The student picks one decision per record: *All checks passed* (allow), or a reason to block. Attempts are
   unlimited, but only a correct first decision scores. There are 4 hints for the whole game.
4. After the last record, three debrief questions (multiple choice and short answer with a key-point self-check)
   unlock the next level.
5. Results appear after Level 4.

## Run it locally

```bash
pip install -r requirements.txt
python app.py                # then open http://127.0.0.1:5000
```

Set `PORT` to use another port. Player progress lives in the server's memory: run a single server process, and
expect a restart to clear everyone's progress.

## Instructor settings

At the top of `app.py`:

| Setting | Now | Effect |
| --- | --- | --- |
| `REQUIRE_QUESTIONS` | `True` | The debrief questions must be answered to unlock the next level |
| `REVEAL_CORRECT_REASON` | `False` | After a wrong blocking reason, name the correct one |
| `HINT_LIMIT` | `4` | Hints for the whole game |
| `MIN_SHORT_ANSWER` | `1` | Minimum characters for a short answer |
| `ENERGY_MARGIN`, `RATIO_MARGIN` | `0.05`, `0.1` | Noise and profile tolerances. Keep them equal to `instructor.py` |

## Repo layout

| Path | What it is |
| --- | --- |
| `app.py` | The game server (Flask): game logic, scoring and the API the page calls |
| `templates/`, `static/` | The page, its script and styles |
| `content/` | Everything the player reads: intro, Rulebook, tools, feedback, levels and questions. See `content/README.md` |
| `levels.json` | Hand-written records per level. Attacks are marked with `"attack"` |
| `answer_keys.json` | Correct verdict, reason code and explanation for every record |
| `game_config.json` | FLOP and energy caps, and the FLOPs-per-kJ band for each workload type |
| `game_data.json` | Generated: config, chip registry and signed records. The game loads this |
| `verify.py` | `verify_signature()`: checks a record's seal against a public key |
| `rot/` | Simulated hardware root of trust: chips, keys, signing, registry. See `rot/README.md` |
| `instructor.py` | Reference policy, used to check the data |
| `check_content.py` | Checks `content/` for gaps: missing hints, unknown placeholders, locked reasons |
| `preview.py` | Prints any level as text, and checks every verdict against the answer keys |

## Changing content or levels

To change wording, edit the files in `content/` and run `python check_content.py`.

To change records:

1. Edit `levels.json`, and give every record an entry in `answer_keys.json` (block entries need a `reason` code).
2. Add a hint for any new record in `content/shifts.json`.
3. Rebuild and check:

```bash
python -m rot.sign_levels    # signs every record and rebuilds game_data.json
python check_content.py
python preview.py all        # fails if any verdict disagrees with answer_keys.json
```

`app.py` runs the same verdict check when it starts and refuses to run if the answer keys disagree.

Never commit `ROT_SEED` or ship the level chips' private keys: anyone with them can forge any chip's seal.

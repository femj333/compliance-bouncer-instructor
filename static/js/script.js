// helper to select an HTML element -> s is a CSS selector
const $ = (s) => document.querySelector(s);

/* Creates HTML elements dynamically
    Params:
        tag -> type of HTML element to create
        props -> attributes, classes, and event handlers
        kids -> child elements or text to put inside it

    Returns the newly created HTML element
 */
function h(tag, props = {}, ...kids) {
    // create the element
    const e = document.createElement(tag);

    for (const [k, v] of Object.entries(props)) {
        // if the property is class, assign it to elements class name
        if (k === "class")
            e.className = v;
        else if (k.startsWith("on")) // event listeners
            e.addEventListener(k.slice(2), v);
        else if (v !== false && v != null) // other properties, set corresponding attribute
            e.setAttribute(k, v === true ? "" : v);
    }
    // add child elements
    add(e, ...kids)

    return e;
}

/* Helper to put content inside HTML elements while ignoring null and false values
    Params:
        parent -> the HTML element to add content to
        kids -> elements to add to parent
 */
function add(parent, ...kids) {
    for (const kid of kids.flat(Infinity))
        if (kid != null && kid !== false) parent.append(kid);
    return parent;
}

/* Handles communication between frontend and flask
    Params:
        path -> the API endpoint
        opts -> additional request options

    Returns the parsed JSON object if the request succeeds
 */
async function api(path, opts={}) {
    // send request
    const res = await fetch(path,
        { headers: {
            "Content-Type": "application/json"
            },
            ...opts
        }
    );

    // convert response to JSON
    const data = await res.json().catch(() => ({}));

    // check for errors
    if (!res.ok)
        throw Object.assign(
            new Error(data.error || res.statusText),
            { status: res.status }
        );

    return data
}

const post = (path, body = {}) =>
    api(path, {
        method: "POST",
        body: JSON.stringify(body)
    });

// format numbers before displaying
const fmt = (n) =>
    Number(n).toLocaleString("en-US", { maximumFractionDigits: 4 });
const SUPERSCRIPT = {
    "0": "\u2070",
    "1": "\u00b9",
    "2": "\u00b2",
    "3": "\u00b3",
    "4": "\u2074",
    "5": "\u2075",
    "6": "\u2076",
    "7": "\u2077",
    "8": "\u2078",
    "9": "\u2079",
    "-": "\u207b"
}

function sciText (n) {
    n = Number(n);
    if (!n) return "0";
    const [mantissa, exponent] = n.toExponential(2).split("e");
    const sup = String(parseInt(exponent, 10)).split("").map((c) => SUPERSCRIPT[c] || c).join("");
    return `${parseFloat(mantissa)} \u00d7 10${sup}`;
}

let config, progress, currentLevel = null;
let meta = {
    tools: [],
    reasons: []
};

// Initializes the game when the webpage loads
async function boot(){
    // get the configuration and player progress
    config = await api("/api/config");
    const me = await api("/api/me");
    progress = me.progress;

    // user has not player yet
    if (!me.onboarded)
        return showOnboarding(startGame, "Start Level 1");
    startGame();
}

function startGame() {
    $("#app").hidden = false;
    // player finished game
    if (progress.every((p) => p.done))
        return showResults();

    // find which level to load
    const first = progress.find(
        (p) => p.unlocked && !p.done
    ) || progress[progress.length - 1];
    loadLevel(first.level);
}

// Dynamically creates navigation buttons for the levels
function renderTabs() {
    // check if game is complete
    const done = progress.every((p) => p.done);

    const buttons = progress.map((p) => {
        // create button label
        const label =
            `Level ${p.level}` +
            (p.complete ? " \u2713" : p.unlocked ? "" : " (locked)");

        // create button
        return h("button", {
            class: p.level === currentLevel ? "active": "",
            disabled: !p.unlocked,
            onclick: () => loadLevel(p.level)
        }, label);
    });

    // display results button if all levels are complete
    if (done)
        buttons.push(h("button", {
            class: currentLevel === "results" ? "active" : "",
            onclick: showResults
        }, "Results"));

    $('#tabs').replaceChildren(...buttons);
}

// updates the progress bar for the currently selected level
function renderBar() {
    // get current level's progress
    const p = progress.find((x) => x.level === currentLevel);

    // update text
    $('#barText').textContent =
        `Level ${p.level}: ${p.solved} of ${p.total} records cleared`;

    // update progress bar
    $('#bar').max = p.total
    $('#bar').value = p.solved

    const banner = $('#banner');
    // level complete
    if (p.complete) {
        // find next level
        const next = progress.find(
            (x) => Number(x.level) === Number(p.level) + 1
        );
        // questions left
        const pending = p.questions_total - p.questions_answered;
        const bits = [h("b", {}, `Level ${p.level} cleared. `)]

        if (pending > 0)
            bits.push(next && !next.unlocked
                ? `Answer the debrief question${pending === 1 ? "" : "s"} below to unlock level ${next.level}. `
                : `The debrief question${pending === 1 ? " is" : "s are"} below. `
            );
        if (next && next.unlocked)
            bits.push("The next level is unlocked. ",
                h("button", {
                    class: "primary",
                    onclick: () => loadLevel(next.level)
                }, `Go to Level ${next.level}`)
            );
        if (!next && p.done)
            bits.push("You have finished every level. ",
                h("button", {
                    class: "primary",
                    onclick: showResults
                }, "View results")
            );
        if (!next && !p.done)
            bits.push("Answer the questions below to see your results.")
        // creates completion message and appropriate button
        banner.replaceChildren(...bits);
        banner.hidden = false;
    } else banner.hidden = true;
}

/* Loads the rules and glossary terms unlocked so far */
async function renderRulebook() {
    const ruleBook = await api("/api/rulebook");

    $('#rulebook').replaceChildren(
        h("h2", {}, "Rules"),
        h("ul", { class: "Rules" }, ruleBook.rules.map((r) =>
            h("li", {}, r.text, Number(r.level) === Number(currentLevel)
                ? h("span", { class: "tag new" }, "new")
                : null))),
        h("details", {},
            h("summary", {}, "Glossary"),
            h("dl", {}, ruleBook.glossary.flatMap((g) =>
                [h("dt", {}, g.term), h("dd", {}, g.definition)]))));
}

/* Loads the records for a specified level
    Params:
        lv -> the level
 */
async function loadLevel(lv) {
    currentLevel = lv
    $('#results').hidden = true;
    $('#briefing').hidden = false;
    $('#barWrap').hidden = false;
    $('#questions').hidden = true;
    $('#rulebookCard').hidden = false;

    // request records from flask
    const data = await api(`/api/level/${lv}`);
    progress = data.progress;
    meta = data;

    // level briefing
    $('#briefing').replaceChildren(
        h("h2", {}, `Level ${lv}: ${data.title}`),
        h("div", {}, data.briefing)
    );
    renderTabs();
    renderBar();
    await renderRulebook();
    // display all records
    $('#records').replaceChildren(
        ...data.records.map(recordCard)
    );
    await renderQuestions();
    window.scrollTo({ top: 0 });
}

// The record's three zones: what the chip sealed, the seal itself, and the lab's sticky notes
function zonesView(s) {
    return h("div", { class: "zones" }, s.zones.map((z) =>
        h("div", { class: "zone-box " + z.id },
        h("b", {}, z.label),
        h("div", { class: "mono" }, z.fields.join(", ")),
        z.note ? h("div", { class: "caption" }, z.note) : null))
    );
}

// The "sealed or not?" exercise: tap a choice for each field, then the answer is shown. Not graded.
function anatomyBlock(s) {
    const fields = s.zones.flatMap((z) =>
        z.fields).sort(() => Math.random() - 0.5);

    const options = {
        "sealed": "Sealed",
        "the seal itself": "The seal itself",
        "not sealed": "Not sealed"
    };

    const reveal = h("div", { hidden: true }, zonesView(s), s.closing
        ? h("p", {}, s.closing)
        : null
    );
    const answered = new Set();

    const rows = fields.map((field) => {
        const result = h("span", { class: "check-res" });
        const buttons = Object.entries(options).map(([value, label]) =>
            h("button", {
                onclick: () => {
                    if (answered.has(field)) return;
                    answered.add(field);
                    const right = s.check.answers[field];
                    result.className = "check-res " + (value === right ? "ok" : "no");
                    result.textContent = value === right ? "\u2713 Right" : `\u2717 It's: ${options[right] || right}`;
                    buttons.forEach((b) => { b.disabled = true; });
                    if (answered.size === fields.length) reveal.hidden = false;
            }
        }, label));
        return h("div", { class: "check-row" },
            h("span", { class: "mono" }, field), buttons, result
        );
    });

    return h("div", {},
        h("p", {}, h("b", {}, s.check.prompt)),
        rows,
        h("p", {},
            h("button", { onclick: () => { reveal.hidden = false; } }, "Show me the answer")
        ),
        reveal
    );
}

// The checks list. Checks that only matter at a later level are shown greyed out.
function checksBlock(s) {
    return h("div", {},
        h("ul", { class: "rules" }, s.items.map((it) => {
            const later = (it.unlock_level || 1) > 1;
            return h("li", { class: later ? "locked" : "" },
                h("b", {}, it.question),
                " ",
                it.why,
                later
                    ? h("span", { class: "tag" }, `Comes into play in Level ${it.unlock_level}`)
                    : null
            );
        })),
        s.closing ? h("p", {}, s.closing) : null);
}

/* Shows the intro screens one at a time
    Params:
        onFinish -> what to do after the last screen
        finishLabel -> text for the last button
 */
async function showOnboarding(onFinish, finishLabel) {
    const { screens } = await api("/api/onboarding");
    const box = $("#onboarding");
    let i = 0;

    $("#app").hidden = true;
    box.hidden = false;

    const finish = async () => {
        await post("/api/onboarding/done");
        box.hidden = true;
        onFinish();
    };

    const render = () => {
        const s = screens[i], last = i === screens.length - 1;
        box.replaceChildren(h("div", { class: "card" },
            h("div", { class: "muted" }, `Intro ${i + 1} of ${screens.length}`),
            h("h2", {}, s.title),
            s.body ? h("p", {}, s.body) : null,
            s.zones ? anatomyBlock(s) : null,
            s.items ? checksBlock(s) : null,
            h("div", { class: "decide" },
                i > 0 ? h("button", { onclick: () => { i--; render(); } }, "Back") : null,
                h("button", { class: "primary", onclick: last ? finish : () => { i++; render(); } },
                    last ? finishLabel : "Next"))));
        window.scrollTo({ top: 0 });
    };
    render();
}

$("#introBtn").addEventListener("click", () =>
    showOnboarding(() => {
        $("#app").hidden = false;
        }, "Back to the game"
    ));

function refTags(q) {
    return q.refs.map((id) => id.startsWith(`L${currentLevel}-`)
        ? h("a", { class: "tag", href: `#rec-${id}` }, id)
        : h("span", { class: "tag" }, id));
}

/* After answering, swap the card for the revealed version and refresh the banner counts */
function replaceQuestion(card, res) {
    progress = res.progress;
    renderTabs();
    renderBar();
    card.replaceWith(questionCard(res.question));
}

function mcBody(q, card) {
    const r = q.result;
    const fb = h("div", { class: "fb" });
    const rows = Object.entries(q.options).map(([key, text]) => h("label",
        { class: "choice opt" + (r ? (key === r.answer ? " good" : key === r.choice ? " bad" : "") : "") },
        h("input", { type: "radio", name: "q-" + q.id, value: key, disabled: !!r, checked: r && r.choice === key }),
        `${key}) ${text}`));

    if (r)
        return [rows, h("div", { class: "q-expl" },
            h("b", {}, r.correct ? "Correct. " : `Not quite. The answer is ${r.answer}. `), r.explanation)];

    const submit = h("button", {
        class: "primary",
        onclick: async () => {
            const choice = card.querySelector("input[type=radio]:checked");
            if (!choice) { fb.className = "fb bad"; fb.textContent = "Choose an option."; return; }
            try {
                replaceQuestion(
                    card,
                    await post(`/api/level/${level}/question/${q.id}`, { choice: choice.value })
                );
            } catch (e) {
                fb.className = "fb bad";
                fb.textContent = e.message;
            }
        }
    }, "Submit answer");
    return [rows, h("div", { class: "decide" }, submit), fb];
}

function shortBody(q, card) {
    const r = q.result;
    const box = h("textarea", { rows: "3", disabled: !!r, placeholder: "Write your answer in a sentence or two" });
    const fb = h("div", { class: "fb" });

    if (!r) {
        const check = h("button", {
            class: "primary",
            onclick: async () => {
                try {
                    replaceQuestion(
                        card,
                        await post(`/api/level/${level}/question/${q.id}`, { text: box.value }));
                } catch (e) {
                    fb.className = "fb bad";
                    fb.textContent = e.message;
                }
            }
        }, "Check against the model answer");
        return [box, h("div", { class: "decide" }, check), fb];
    }

    box.value = r.text;
    const count = h("p", { class: "fb good" });
    const boxes = r.key_points.map((point, i) => h("label", { class: "keypoint" },
        h("input", {
            type: "checkbox", checked: r.ticked.includes(i),
            onchange: async () => {
                const ticked = boxes.map((b, j) =>
                    b.querySelector("input").checked ? j : -1).filter((j) => j >= 0);
                try {
                    await post(`/api/level/${level}/question/${q.id}`, { ticked });
                    updateCount(ticked.length);
                } catch (e) {
                    count.className = "fb bad";
                    count.textContent = e.message;
                }
            }
        }),
        point));
    const updateCount = (n) => {
        count.className = "fb good";
        count.textContent = `You covered ${n} of ${r.key_points.length} key points.`;
    };
    updateCount(r.ticked.length);

    return [box,
        h("div", { class: "q-expl" }, h("b", {}, "Model answer: "), r.model_answer),
        h("p", { class: "muted" }, "Tick the key points your own answer covered:"),
        boxes, count];
}

function questionCard(q) {
    const card = h("div", { class: "qcard", id: "q-" + q.id });
    add(card,
        h("b", {}, q.prompt),
        h("div", { class: "q-meta" },
            h("span", { class: "tag" }, q.type === "mc" ? "Multiple choice" : "Short answer"),
            h("span", { class: "tag" }, `${q.points} point${q.points === 1 ? "" : "s"}`),
            refTags(q)),
        q.type === "mc" ? mcBody(q, card) : shortBody(q, card));
    return card;
}

// Shows the level's debrief questions once every record in the level is cleared
async function renderQuestions() {
    const box = $("#questions");
    const p = progress.find((x) => x.level === currentLevel);
    if (!p || !p.complete || !p.questions_total) { box.hidden = true; return; }

    const data = await api(`/api/level/${level}/questions`);
    box.replaceChildren(
        h("h2", {}, "Debrief questions"),
        h("p", { class: "muted" }, "Multiple choice is one attempt. For short answers, write your own answer first, " +
                                   "then compare it with the model answer."),
        ...data.questions.map(questionCard));
    box.hidden = false;
}

// Resets the game
async function startOver() {
    await api("/api/reset", {
        method: "POST"
    });

    location.reload();
}

// A question as it appears on the results page
function resultQuestion(q) {
    const r = q.result;
    const head = h("p", {}, h("b", {}, q.prompt));
    if (!r) return h("div", { class: "qcard" }, head, h("p", { class: "muted" }, "Not answered."));

    if (q.type === "mc")
        return h("div", { class: "qcard" }, head,
            h("p", {}, `Your answer: ${r.choice}) ${q.options[r.choice]} `,
                h("span", { class: r.correct ? "ok" : "no" }, r.correct
                    ? "Correct"
                    : `Incorrect (the answer is ${r.answer})`
                )
            ),
            h("p", { class: "caption" }, r.explanation));

    return h("div", { class: "qcard" }, head,
        h("p", {},
            h("b", {}, "Your answer: "),
            r.text
        ),
        h("p", {},
            h("b", {}, "Model answer: "),
            r.model_answer
        ),
        h("p", { class: "caption" },
            `You covered ${r.ticked.length} of ${r.key_points.length} key points.`
        )
    );
}

// Displays final results
async function showResults() {
    // request results from flask
    const r = await api("/api/results");
    currentLevel = "results";
    renderTabs();

    for (const id of ['#briefing', '#barWrap', '#banner', '#rulebookCard', `#questions`])
        $(id).hidden = true;
    $('#records').replaceChildren();

    const callText = (x) =>
        x.verdict === "allow" ? "Allow" : `Block: ${config.reasons[x.reason] || x.reason}`

    // build results page
    $('#results').replaceChildren(
        h("div", { class: "card" },
            h("h2", {}, "Game complete"),
            h("p", {}, `You cleared all ${r.total} records. ${r.first_try} were right on the first try, 
            and you made ${r.attempts} submissions in total.`),
            h("p", {}, `Debrief: ${r.mc_correct} of ${r.mc_total} multiple-choice questions correct. ` +
                        `${r.short_answered} of ${r.short_total} short answers written, with ` +
                        `${r.points_ticked} of ${r.points_possible} key points self-checked.`),
            h("button", {
                class: "primary",
                onclick: startOver
            }, "Play again")
        ),
        ...r.levels.map(
            (L) => h("div", { class: "card" },
                h("h2", {}, `Level ${L.level}: ${L.first_try} of ${L.records.length} right on the first try`),
                h("div", { class: "tablewrap" }, h("table", {},
                    h("thead", {},
                        h("tr", {},
                            ["Record", "Your Call", "Tries", "Why", "Your explanation"]
                                .map((t) => h("th", {}, t))
                        )
                    ),
                    h("tbody", {},
                        L.records.map((x) => h("tr", {},
                            h("td", { class: "mono" }, x.record_id),
                            h("td", {}, callText(x)),
                            h("td", {}, String(x.attempts)),
                            h("td", {}, x.message),
                            h("td", {}, x.notes || "-"))
                        )
                    )
                )),
                L.questions.length ? h("h2", {}, "Debrief questions") : null,
                L.questions.map(resultQuestion)
            )
        )
    );

    $('#results').hidden = false;
    window.scrollTo({ top: 0 });
}

// start over button
$('#resetBtn').addEventListener("click", () => {
    if (confirm("Start over? Your progress will be cleared."))
        startOver();
});

/* Creates a paragraph containing pass or fail indicator with a description
    Params:
        ok -> whether the check passed
        text -> the description to display
 */
function line(ok, text) {
    return h(
        "p",
        {},
        h("span", {
            class : ok ? "ok" : "no"
        }, ok ? "PASS " : "FAIL "),
        text
    );
}

/* A labeled bar showing how much of a cap is used */
function meter(label, value, cap, text) {
    const pct = Math.min(100, (value / cap) * 100);

    return h("div", { class: "meter-row" },
        h("span", {}, label),
        h("div", { class: "meter" },
            h("div", { class: "fill" + (value > cap ? " over" : ""), style: `width:${pct}%`})),
        h("span", { class: "meter-text mono" }, text)
    );
}

/* The profile gauge */
function gauge(d) {
    const top = Math.max(...d.bands.map((b) => b.wide_high), d.ratio) * 1.08;
    const x = (v) =>
        `${(v / top) * 100}%`;
    const rows = d.bands.map((b) => h("div", { class: "track-row" },
        h("span", {}, b.type),
        h("div", { class: "track" },
            h("div", {
                class: `band wide ${b.type}`,
                style: `left:${x(b.wide_low)};width:${x(b.wide_high - b.wide_low)}`}
            ),
            h("div", {
                class: `band core ${b.type}`,
                style: `left:${x(b.low)};width:${x(b.high - b.low)}`}
            ),
            h("div", {
                class: "needle",
                style: `left:${x(d.ratio)}`,
                title: sciText(d.ratio) }
            )
        )));

    return h("div", {},
            h("div", { class: "axis" },
                h("span", {}, "0"),
                h("span", {}, `${sciText(top)} FLOPs per kJ`)),
            rows);
}

/* The energy bar with the noise margin shaded, and a needle at the owner's total */
function noiseBar(d) {
    const top = Math.max(d.energy_limit * 1.1, d.total_energy * 1.05);
    const x = (v) =>
        `${(v / top ) * 100}%`

    return h("div", { class: "track-row" },
            h("span", { }, "energy"),
            h("div", { class: "track" },
                h("div", {
                    class: "band zone clear",
                    style: `left:0;width:${x(d.margin_limit)}`
                }),
                h("div", {
                    class: "band zone margin",
                    style: `left:${x(d.margin_limit)};width:${x(d.energy_limit - d.margin_limit)}`
                }),
                h("div", {
                    class: "band zone over",
                    style: `left:${x(d.energy_limit)};right:0`
                }),
                h("div", {
                class: "needle",
                style: `left:${x(d.total_energy)}`,
                title: `${d.total_energy} kJ` }
                )
            ));
}

/* Determines how to display the results of the verification tool
    Params:
        tool -> the tool being used (evidence, totals, profile)
        d -> data returned by flask
 */
function renderTool(tool, d) {
    if (tool === "registry")
        return [d.listed
            ? line(true, `${d.chip_id} is in the registry (owner ${d.owner}).`)
            : line(false, `${d.chip_id} is not in the registry.`)
        ];

    if (tool === "signature")
        return [
            d.valid === null // check if signature valid
                ? h("p", { class: "muted" }, "No registered key to check against.")
                : line(
                    d.valid,
                    d.valid
                        ? "The seal matches the registered key."
                        : "The seal does not match the registered key."
                )
        ];

    if (tool === "counter_ledger")
        return [
            d.fresh === null // check if chip is fresh
                ? h("p", { class: "muted" }, "Unknown chip: nothing to compare against.")
                : line(
                    d.fresh, `Counter ${d.counter} last accepted ${d.last_counter}.` +
                    (d.fresh ? "Higher, so it's new." : "Not higher, so it's not new.")
                )
        ];

    if (tool === "owner_tally") {
        // check if records passed evidence checks
        if (!d.charged) return [
            h("p", {}, "This report isn't trusted, so it is not charged to any owner.")
        ];

        // accepted jobs, flop and energy usage
        return [
            h("p", {}, `Owner ${d.owner}: ${d.jobs} accepted job${d.jobs === 1 ? "" : "s"} so far, including this one.`),
            meter("FLOPS (training)", d.flops, d.flop_limit, `${sciText(d.flops)} of ${sciText(d.flop_limit)}`),
            d.show_energy
                ? meter("Energy", d.energy_kj, d.energy_limit, `${fmt(d.energy_kj)} of ${d.energy_limit}  kJ`)
                : null,
        ];
    }

    if (tool === "profile_gauge") {
        // check valid ratio
        if (d.ratio == null)
            return[
                h("p", {}, `No reference band for declared type "${d.declared_type}".`)
            ];

        const fits = d.fits.length ? d.fits.join(" and ") : "neither type";
        return [
            gauge(d),
            h("p", { class: "mono" }, `${sciText(d.ratio)} FLOPS per kJ fits: ${fits} (with ${Math.round(d.tolerance * 100)}% tolerance.`),
            line(d.inside_declared, d.inside_declared
                ? `The claim "${d.declared_type}" fits.`
                : `The claim "${d.declared_type}" doesn't fit.` )
        ];

    }

    if (tool === "case_file") {
        if (!d.entries.length)
            return [
                h("p", {}, "No earlier reports for this owner and job.")
            ];

        return [
            h("div", { class: "tablewrap" },
                h("table", {},
                    h("thead", {},
                        h("tr", {}, ["Record", "Counter", "FLOPs", "Energy(kJ)", "Declared"].map((t) =>
                            h("th", {}, t)))),
                    h("tbody", {}, d.entries.map((e) =>
                        h("tr", {},
                            h("td", { class: "mono" }, e.record_id),
                            h("td", {}, String(e.counter)),
                            h("td", { class: "mono" }, fmt(e.flops)),
                            h("td", {}, String(e.energy_kj)), h("td", {}, e.declared_type)
                        ))
                    )))
        ];
    }

    if (tool === "noise_overlay") {
        if (!d.charged)
            return [
                h("p", {}, "This report isn't trusted, so there's no total to show.")
            ];

        const words = {
            clear: "well clear of the cap.",
            margin: "inside the noise margin.",
            over: "over the cap."
        };

        return [
            noiseBar(d),
            h("p", { class: "mono" }, `${fmt(d.total_energy)} kJ against a ${d.energy_limit} kJ cap (margin starts at ${d.margin_limit}): ${words[d.zone]}`)
        ];
    }

    if (tool === "hint")
        return [
            h("p", {}, d.text)
        ]
}

/* Creates record cards
    Params:
        rec -> the record
 */
function recordCard(rec) {
    const m = rec.measured,
        rid = rec.record_id,
        solved = !!rec.saved;

    const out = h("div");
    const fb = h("div", {class: "fb"});

    // reason dropdown
    const reason = h(
        "select",
        { disabled: solved, hidden: true },
        h("option", { value: "" }, "Choose a reason..."),
        meta.reasons.map((r) =>
            h("option", { value: r.code }, r.label)
        )
    );

    // explanation box
    const notes = h("textarea", {
        rows: "2",
        disabled: solved,
        placeholder: config.require_explanation
            ? "Explain your reasoning (required)"
            : "Explain your reasoning (optional)"
    });

    // allow/block radio buttons
    const radio = (v) =>
        h(
            "label",
            { class: "choice" },
            h("input", {
                type: "radio",
                name: "d-" + rid,
                value: v,
                disabled: solved,
                onchange: () => {
                    reason.hidden = v !== "block";
                }
            }),
            v === "allow" ? "Allow" : "Block"
        );

    // submit button and card
    const submit = h(
        "button",
        {
            class: "primary",
            disabled: solved
        },
        "Submit decision"
    );
    const card = h(
        "div",
        {
            class: "rec" + (solved ? " solved" : ""),
            id: "rec-" + rid
        }
    );

    // record already solved
    if (solved) {
        reason.hidden = rec.saved.verdict !== "block";
        reason.replaceChildren(
            h("option", {}, config.reasons[rec.saved.reason] || "")
        );
        notes.value = rec.saved.notes || "";
    }

    /* Creates the verification tool buttons
        Params:
            tool -> which backend tool to request (evidence, totals, profile)
            label -> text to display on the button
     */
    const toolBtn = (tool) => h("button", {
        title: tool.shows,
        onclick: async () => {
            // check if tool is already open
            const open = out.querySelector(
                `[data-tool=${tool.id}]`
            );
            // close it if already open
            if (open) {
                open.remove();
                return;
            }

            try {
                // request verification information
                const d = await api(
                    `/api/level/${currentLevel}/record/${rid}/${tool.id}`
                );

                // create new container for tool's output
                out.append(
                    h(
                        "div",
                        {
                            class: "tool-out",
                            "data-tool": tool.id
                        },
                        h("b", {}, tool.name),
                        renderTool(tool.id, d),
                        tool.cannot_tell_you === "n/a"
                            ? null
                            : h("p", { class: "caption" },
                                h("b", {}, "Shows: "), tool.shows),
                        tool.cannot_tell_you === "n/a"
                            ? null
                            : h("p", { class: "caption" },
                                h("b", {}, "Can't tell you: "), tool.cannot_tell_you),
                    )
                );
            } catch (e) {
                fb.className = "fb bad";
                fb.textContent = e.message;
            }
        }
    }, tool.name);

    // submitting a decision
    submit.addEventListener("click", async () => {
        // find the selected radio button
        const choice = card.querySelector(
            "input[type=radio]:checked"
        );
        // validate selections
        if (!choice || (choice.value === "block" && !reason.value)) {
            fb.className = "fb bad";
            fb.textContent = "Choose Allow or Block, and a reason.";
            return;
        }
        try {
            // send answers to flask to determine if correct
            const r = await post(
                `/api/level/${currentLevel}/answer`,
                {
                        record_id: rid,
                        verdict: choice.value,
                        reason: reason.value,
                        notes: notes.value
                    }
            );

            // update player's progress, navigation, progress bar
            progress = r.progress;
            renderTabs();
            renderBar();

            // check if answer was correct
            if (r.correct) {
                // players answer
                const saved = {
                    verdict: choice.value,
                    reason: choice.value === "block" ? reason.value : null,
                    notes: notes.value,
                    message: r.message,
                    stamp: r.stamp
                }

                // new record card with player's answer
                card.replaceWith(
                    recordCard({
                        ...rec,
                        saved
                    })
                );

                // level is cleared, show debrief questions
                if (r.level_complete)
                    await renderQuestions();

                // check if all levels are complete
                if (progress.every((p) => p.done && p.questions_answered === p.questions_total))
                    setTimeout(showResults, 800);
            } else {
                fb.className = "fb bad";
                fb.textContent = r.message;
            }
        } catch (e) {
            fb.className = "fb bad";
            fb.textContent = e.message;
        }
    });

    if (solved) {
        reason.hidden = rec.saved.verdict !== "block";
        reason.replaceChildren(
            h("option", {}, config.reasons[rec.saved.reason] || "")
        );
        notes.value = rec.saved.notes || "";
    }

    // put together the record card
    add(
        card,
        // record identification
        h("div", { class: "rec-top" },
            // record id
            h("span", { class: "badge" }, rid),
            // chip id, job id, counter
            h("span", { class: "mono" },
                `${m.chip_id} \u00b7 ${m.job_id} \u00b7 counter ${m.counter}`
            ),
            // declared workload type
            h("span", { class: "tag" },
                "declared: " + rec.declared_type
            ),
            // whether record already cleared
            solved ? h ("span", { class: "ok" }, "cleared") : null
        ),

        // measurements
        h("div", { class: "vals" },
            h("div", {},
                // flops
                h("span", {}, "FLOPs"),
                h("b", { class: "mono" }, fmt(m.flops))
            ),
            h("div", {},
                // energy
                h("span", {}, "Energy (kJ)"),
                h("b", { class: "mono" }, String(m.energy_kj))
            ),
            h("div", {},
                // signature
                h("span", {}, "Signature"),
                h("b", { class: "mono", title: rec.signature }, rec.signature.slice(0, 20) + "\u2026")
            ),
        ),

        // verification tool buttons
        solved
            ? null
            : h("div", { class: "tools" }, meta.tools.map(toolBtn)),
        // tool output area
        out,

        solved ? h("div", { class: "stamp-row" },
                h("span", { class: "stamp " + rec.saved.verdict }, rec.saved.stamp),
                h("span", { class: "why" }, rec.saved.message)) : null,

        // decision controls
        h("div", { class: "decide" },
            radio("allow"),
            radio("block"),
            reason,
            solved ? null : submit
        ),

        // explanation field
        h("div", {}, notes),
        // feedback container
        fb
    );

    // restore collected answer
    if (solved)
        card.querySelector("input[value='" + rec.saved.verdict + "']").checked = true;
    return card;
}

boot();
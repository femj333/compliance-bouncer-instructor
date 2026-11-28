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
    for (const kid of kids.flat()) if (kid != null) e.append(kid);

    return e;
}

/* Helper to put content inside HTML elements while ignoring null and false values
    Params:
        parent -> the HTML element to add content to
        kids -> elements to add to parent
 */
function add(parent, ...kids) {
    for (const kid of kids.flat())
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

// format numbers before displaying
const fmt = (n) =>
    Number(n).toLocaleString("en-US", { maximumFractionDigits: 4 });
const sci = (n) =>
    Number(n).toExponential(2);
const pct = (a, b) =>
    Math.round((a / b) * 100) + "%";

let config, progress, currentLevel = null;

// Initializes the game when the webpage loads
async function boot(){
    // get the configuration and player progress
    config = await api("/api/config");
    const me = await api("/api/me");
    progress = me.progress;

    // display the facility rules
    $('#rules').replaceChildren(
        ...config.rules.map((r) => h("li", {}, r))
    );

    // player finished game
    if (progress.every((p) => p.complete))
        return showResults();

    // find which level to load
    const first = progress.find(
        (p) => p.unlocked && !p.complete
    ) || progress[progress.length - 1];
    loadLevel(first.level)
}

// Dynamically creates navigation buttons for the levels
function renderTabs() {
    // check if game is complete
    const done = progress.every((p) => p.complete);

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

        // creates completion message and appropriate button
        banner.replaceChildren(
            h("b", {}, `Level ${p.level} cleared. `),
            next ? "The next level is unlocked. ": "You have finished every level. ",
            next ? h("button", {
                class: "primary",
                onclick: () => loadLevel(next.level)
                }, `Go to Level ${next.level}`)
                : h("button", {
                    class: "primary",
                onclick: showResults
                }, "View results")
        );
        banner.hidden = false;
    } else banner.hidden = true;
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

    // briefing header and description
    $('#briefing').replaceChildren(
        h("h2", {}, `Level ${lv}`),
        h("div", {}, config.briefings[lv] || "")
    );

    // request records from flask
    const data = await api(`/api/level/${lv}`);
    progress = data.progress;

    renderTabs();
    renderBar();

    // display all records
    $('#records').replaceChildren(
        ...data.records.map(recordCard)
    );
    window.scrollTo({ top: 0 });
}

// Resets the game
async function startOver() {
    await api("/api/reset", {
        method: "POST"
    });

    location.reload();
}

// Displays final results
async function showResults() {
    // request results from flask
    const r = await api("/api/results");
    currentLevel = "results";
    renderTabs();

    for (const id of ['#briefing', '#barWrap', '#banner'])
        $(id).hidden = true;
    $('#records').replaceChildren();

    // convert reason codes into readable labels
    const label = (code) =>
        (config.reasons.find((x) => x.code === code) || {}).label || code;

    // build results page
    $('#results').replaceChildren(
        h("div", { class: "card" },
            h("h2", {}, "Game complete"),
            h("p", {}, `You cleared all ${r.total} records. ${r.first_try} were right on the first try, 
            and you made ${r.attempts} submissions in total.`),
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
                            ["Record", "Decision", "Reason", "Tries", "Your explanation"]
                                .map((t) => h("th", {}, t))
                        )
                    ),
                    h("tbody", {},
                        L.records.map((x) => h("tr", {},
                            h("td", { class: "mono" }, x.record_id),
                            h("td", {}, x.verdict === "allow" ? "Allow": "Block"),
                            h("td", {}, label(x.reason)),
                            h("td", {}, String(x.attempts)),
                            h("td", {}, x.notes || "-"))
                        )
                    )
                ))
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

/* Determines how to display the results of the verification tool
    Params:
        tool -> the tool being used (evidence, totals, profile)
        d -> data returned by flask
 */
function renderTool(tool, d) {
    if (tool === "evidence") {
        return [
            d.endorsed // check if chip in registry
                ? line(true, `Endorsement: ${d.chip_id} is in the registry (owner ${d.owner}).`)
                : line(false, `Endorsement: ${d.chip_id} is not in the registry.`),
            d.signature_valid === null // check if signature valid
                ? h("p", { class: "muted" }, "Integrity: not checked (unknown chip).")
                : line(
                    d.signature_valid,
                    d.signature_valid
                        ? "Integrity: the signature matches the chip's key."
                        : "Integrity: the signature does not match the chip's key."
                ),
            d.fresh === null // check if chip is fresh
                ? h("p", { class: "muted" }, "Freshness: not checked (unknown chip).")
                : line(
                    d.fresh,
                d.fresh
                    ? `Freshness: counter ${d.counter} is newer than the last accepted counter (${d.last_counter}).`
                    : `Freshness: counter ${d.counter} is not newer than the last accepted counter (${d.last_counter}).`
                ),
        ];
    }

    if (tool === "totals") {
        // check if records passed evidence checks
        if (!d.charged) return [
            h("p", {}, "This record fails the evidence checks, so it is not charged to any owner.")
        ];

        // accepted jobs, flop and energy usage
        return [
            h("p", {}, `Owner ${d.owner}: ${d.jobs} accepted job${d.jobs === 1 ? "" : "s"} so far, including this one.`),
            h("p", { class: "mono" }, `FLOPs: ${fmt(d.flops)} (${pct(d.flops, d.flop_limit)} of the ${sci(d.flop_limit)} limit)`),
            h("p", { class: "mono" }, `Energy: ${fmt(d.energy_kj)} kJ (${pct(d.energy_kj, d.energy_limit_kj)} of the ${d.energy_limit_kj} limit)`),
        ];
    }

    // check valid ratio
    if (d.flops_per_kj == null)
        return[
            h("p", {}, `No reference and for declared type "${d.declared_type}".`)
        ];

    // reference ranges
    const [low, high] = d.band;
    const [wlow, whigh] = d.band_with_tolerance;

    return[
        h("p", { class: "mono" }, `FLOPs per kJ: ${sci(d.flops_per_kj)}`),
        h("p", { class: "mono" }, `Reference band for "${d.declared_type}": ${sci(low)} to ${sci(high)}`),
        h("p", { class: "mono" }, `With ${Math.round(d.tolerance * 100)}% tolerance: ${sci(wlow)} to ${sci(whigh)}`),
        line(
            d.inside,
            d.inside
                ? "Inside the tolerance band."
                : "Outside the tolerance band."
        ),
    ];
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
    const selected = h(
        "select",
        {disabled: solved},
        h("option", {value: ""}, "Choose a reason..."),
        config.reasons.map((r) =>
            h("option", {value: r.code}, r.label)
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
            {class: "choice"},
            h("input", {
                type: "radio",
                name: "d-" + rid,
                value: v,
                disabled: solved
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
        const lbl = (
            config.reasons.find((r) => r.code === rec.saved.reason) || {}
        ).label || rec.saved.reason;

        selected.replaceChildren(h("option", {}, lbl));
        notes.value = rec.saved.notes || "";
    }

    /* Creates the verification tool buttons
        Params:
            tool -> which backend tool to request (evidence, totals, profile)
            label -> text to display on the button
     */
    const toolBtn = (tool, label) => h("button", {
        onclick: async (ev) => {
            // check if tool is already open
            const panel = out.querySelector(
                "[data-tool='" + tool + "']"
            );
            // close it if already open
            if (panel) {
                panel.remove();
                return;
            }

            try {
                // request verification information
                const d = await api(
                    `/api/level/${currentLevel}/record/${rid}/${tool}`
                );

                // create new container for tool's output
                out.append(
                    h(
                        "div",
                        {
                            class: "tool-out",
                            "data-tool": tool
                        },
                        h("b", {}, label),
                        renderTool(tool, d)
                    )
                );
            } catch (e) {
                fb.className = "fb bad";
                fb.textContent = e.message;
            }
        }
    }, label);

    // submitting a decision
    submit.addEventListener("click", async () => {
        // find the selected radio button
        const choice = card.querySelector(
            "input[type=radio]:checked"
        );
        // validate selections
        if (!choice || !selected.value) {
            fb.className = "fb bad";
            fb.textContent = "Choose Allow or Block, and a reason.";
            return;
        }
        try {
            // send answers to flask to determine if correct
            const r = await api(
                `/api/level/${currentLevel}/answer`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        record_id: rid,
                        verdict: choice.value,
                        reason: selected.value,
                        notes: notes.value
                    })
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
                    reason: selected.value,
                    notes: notes.value,
                }

                // new record card with player's answer
                card.replaceWith(
                    recordCard({
                        ...rec,
                        saved
                    })
                );

                // check if all levels are complete
                if (progress.every((p) => p.complete))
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
        solved ? null : h("div", { class: "tools" },
                toolBtn("evidence", "Verify Evidence"),
                toolBtn("totals", "Owner totals"),
                toolBtn("profile", "Type profile")
        ),
        // tool output area
        out,

        // decision controls
        h("div", { class: "decide" },
            radio("allow"),
            radio("block"),
            selected,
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
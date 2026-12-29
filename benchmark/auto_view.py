"""Build an offline comparison from the saved automatic benchmark results."""

import json
from pathlib import Path


ROOT = Path(__file__).resolve().parent

HTML = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Automatic verification · Synthetic benchmark</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f4f6f7;color:#183146;font:15px/1.52 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:1120px;margin:auto;padding:34px 24px 64px}
h1{font-size:clamp(28px,5vw,39px);letter-spacing:-.04em;margin:3px 0 6px;line-height:1.2}
h2{font-size:20px;margin:0;letter-spacing:-.02em}
p{margin:8px 0 16px;max-width:86ch}
small,.muted{color:#52697b;font-size:13px}
label,small{font-weight:650}
.kicker{font-size:12px;font-weight:750;letter-spacing:.12em;color:#126957;text-transform:uppercase}
nav,.line,.filters{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.line{justify-content:space-between;margin:16px 0 10px}
button,input{font:inherit;font-size:14px;padding:8px 13px;background:white;border:1px solid #b8c8d3;color:inherit;border-radius:8px}
button,summary{cursor:pointer}
button:hover,summary:hover{background:#edf4f7}
button[aria-pressed=true]{background:#17374e;color:white;border-color:#17374e}
:focus-visible{outline:3px solid #227bbd;outline-offset:2px}
input{width:min(100%,340px)}
.metrics,.compare{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:12px 0}
.metrics div,.compare div,.breakdown{background:white;padding:14px 18px;border-radius:9px;border:1px solid #dae2e7}
.metrics strong{display:block;font-size:25px;letter-spacing:-.03em;font-variant-numeric:tabular-nums}
.metrics strong span{color:#08715a}
.breakdown{margin-bottom:24px;padding:10px 18px}
.breakdown p{max-width:none;margin:4px 0}
.breakdown b{font-variant-numeric:tabular-nums}
#scope{margin:8px 0;max-width:none}
details.case{background:white;border:1px solid #dbe3e8;border-radius:10px;margin:9px 0}
summary{padding:14px 18px;border-radius:9px}
summary::marker{color:#52697b}
.case>summary{display:grid;grid-template-columns:14px minmax(54px,auto) 1fr auto;gap:8px;align-items:center;font-weight:600;list-style:none}
.case>summary::before{content:'+';color:#49728b}
.case[open]>summary::before{content:'−'}
.case[open]>summary{border-bottom:1px solid #e1e8ee;border-radius:9px 9px 0 0}
code{font-size:13px;color:#52697b}
.tag{font-size:12px;padding:4px 10px;border-radius:6px;color:#095d4b;background:#daf4e9}
.held{background:#fcf0da;color:#7e4b08}
.error{background:#fce7e5;color:#9a322c}
.body{padding:2px 20px 18px}
.compare div{background:#f6f9fb;border:0;padding:12px;font-size:14px}
.compare small{display:block;margin-bottom:4px}
.body p{margin:6px 0;max-width:none}
.source{margin:8px 0 0}
.source summary{font-size:14px;padding:7px;color:#165e88}
blockquote{margin:4px 0;padding:10px 14px;border-left:3px solid #65a995;background:#f5faf8;white-space:pre-wrap;max-width:90ch}
@media(max-width:690px){
 main{padding:20px 12px}.metrics{gap:5px}.metrics div{padding:8px}.metrics strong{font-size:17px}
 .metrics small{font-size:12px;display:block;min-height:36px}.compare{grid-template-columns:1fr;gap:4px}
 .case>summary{grid-template-columns:12px 1fr auto;padding:10px}.case>summary .question{grid-column:2/-1;grid-row:2}
 .body,.breakdown{padding:7px 12px 12px}.filters button{font-size:13px;padding:7px}input{width:100%}
}
@media(max-width:390px){
 .metrics{grid-template-columns:1fr}.metrics div{display:flex;align-items:center;justify-content:space-between}
 .metrics small{min-height:0}
}
</style>
</head>
<body>
<main>
<div class="kicker">Synthetic benchmark &nbsp; / &nbsp; Offline report</div>
<h1>Automatic verification</h1>
<p>Compare the article returned by section cosine with the verifier’s decision. A hold means no article
was returned. Choosing the correct article and quoting the reference section are separate checks.</p>
<div class="line">
<nav aria-label="Question set">
<button data-set="all" aria-pressed="true">All sets</button>
<button data-set="check" aria-pressed="false">Follow-up</button>
<button data-set="conditions" aria-pressed="false">Conditions</button>
<button data-set="transfer" aria-pressed="false">Transfer</button>
<button data-set="new" aria-pressed="false">First test</button>
<button data-set="prior" aria-pressed="false">Prior</button>
</nav>
<small>Before → After &nbsp; · &nbsp; Section cosine → Automatic verification</small>
</div>
<section aria-label="Full question set">
<div class="metrics" id="metrics"></div>
<div class="breakdown" id="breakdown"></div>
</section>
<section aria-labelledby="questions">
<div class="line">
<h2 id="questions">Questions</h2>
<input id="search" type="search" aria-label="Search questions, IDs, articles or reasons" placeholder="Search questions, IDs, articles or reasons">
</div>
<nav class="filters" aria-label="Filter by outcome" id="filters"></nav>
<p id="scope" class="muted"></p>
<small id="count" role="status"></small>
<div id="ledger"></div>
</section>
<noscript>Enable JavaScript to browse this offline report.</noscript>
</main>
<script type="application/json" id="data">__DATA__</script>
<script>
"use strict";
const byId = id => document.getElementById(id);
const {details:rows,titles} = JSON.parse(byId("data").textContent);
const sets = document.querySelectorAll("[data-set]");
let dataset = "all";
let choice = "All";

const correct = (r, key) => r.expected != null && r[key] === r.expected;
const wrong = (r, key) => r.expected != null && r[key] != null && !correct(r,key);
const unsupported = (r, key) => r.expected == null && r[key] != null;
const supported = r => correct(r,"after");
const preserved = r => correct(r,"before") && supported(r);
const lost = r => correct(r,"before") && !supported(r);
const recovered = r => !correct(r,"before") && supported(r);
const filters = {
  "All": [() => true, "Unsupported questions have no matching article. The totals above cover the full set."],
  "Lost": [lost, "Section cosine found the correct article. The verifier held it or returned the wrong article."],
  "Recovered": [recovered, "The verifier found a correct article that section cosine missed."],
  "Unsupported returns": [r => unsupported(r,"after"), "The verifier returned an article when none was expected."],
  "Unsupported held": [r => r.expected == null && r.after == null, "The verifier held questions with no matching article."],
  "Wrong": [r => wrong(r,"after"), "The verifier returned a different article from the expected one."],
  "Supported": [supported, "The verifier returned the correct article. Check each question for the reference section."]
};

function add(parent, tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  parent.append(node);
  return node;
}
function article(id) {
  return titles[id] ? id + " · " + titles[id] : String(id);
}
function summary(group) {
  const metrics = byId("metrics");
  metrics.replaceChildren();
  function metric(title, test) {
    const total = key => group.filter(r => test(r,key)).length;
    const box = add(metrics,"div");
    add(box,"small",title);
    const count = add(box,"strong",total("before") + " → ");
    add(count,"span",total("after"));
  }
  metric("Correct articles",correct);
  metric("Wrong articles",wrong);
  metric("Unsupported returns",unsupported);
  const box = byId("breakdown");
  box.replaceChildren();
  const changes = add(box,"p","The verifier ");
  add(changes,"b","preserved " + group.filter(preserved).length);
  changes.append(" and ");
  add(changes,"b","lost " + group.filter(lost).length);
  changes.append(" of the original correct matches. It ");
  add(changes,"b","recovered " + group.filter(recovered).length);
  changes.append(" that section cosine missed.");
  const checkable = group.filter(r => supported(r) && r.reference != null);
  const coverage = add(box,"p",null,"muted");
  if (checkable.length) {
    coverage.append("The quoted evidence included the reference section for ");
    add(coverage,"b",checkable.filter(r => r.hit).length + " of " + checkable.length);
    coverage.append(" correct final matches with a known section.");
  } else {
    coverage.append("No correct final matches had a reference section to check.");
  }
}
function outcome(r) {
  if (lost(r)) return [r.after == null ? "Lost · Held" : "Lost · Wrong article","error"];
  if (recovered(r)) return ["Recovered",""];
  if (supported(r)) return ["Preserved",""];
  if (unsupported(r,"after")) return ["Unsupported return","error"];
  if (wrong(r,"after")) return ["Wrong article","error"];
  return r.expected == null ? ["Unsupported held",""] : ["Held","held"];
}
function entry(row) {
  const card = add(byId("ledger"),"details",null,"case");
  const header = add(card,"summary");
  add(header,"code",row.id);
  add(header,"span",row.question,"question");
  const [label,cls] = outcome(row);
  add(header,"span",label,"tag " + cls);
  card.addEventListener("toggle",() => {
    if (!card.open || card.children.length > 1) return;
    const body = add(card,"div",null,"body");
    const comparison = add(body,"div",null,"compare");
    function cell(title,value) {
      const box = add(comparison,"div");
      add(box,"small",title);
      add(box,"span",value);
    }
    const section = row.reference == null ? "" : " · §" + row.reference;
    cell("Expected",row.expected == null ? "Hold · No matching article" : article(row.expected) + section);
    cell("Before · Section cosine",row.before == null ? "Held" : article(row.before));
    cell("After · Automatic verification",row.after == null ? "Held" : article(row.after));
    const reason = add(body,"p");
    add(reason,"strong","Decision reason");
    reason.append(" · " + row.reason);
    add(body,"p",row.kind + " · Score " + row.score,"muted");
    add(body,"p","Candidates · " + (row.candidates.map(article).join(" / ") || "None"),"muted");
    if (row.reference != null) {
      add(body,"p","Reference section " + row.reference + (row.hit ? " included" : " missing"),
          row.hit ? "tag" : "tag held");
    }
    if (!row.evidence.length) add(body,"p","No sections quoted.","muted");
    for (const quote of row.evidence) {
      const source = add(body,"details",null,"source");
      add(source,"summary",article(quote.page) + " · §" + quote.section + " · " + quote.heading);
      add(source,"blockquote",quote.text);
    }
  });
  return card;
}
function casesFor(name) {
  return name === "all" ? rows : rows.filter(r => r.dataset === name);
}
function render() {
  const group = casesFor(dataset);
  for (const btn of sets) btn.setAttribute("aria-pressed",btn.dataset.set === dataset);
  summary(group);
  for (const btn of byId("filters").children) {
    const name = btn.dataset.filter;
    btn.textContent = name + " · " + group.filter(filters[name][0]).length;
    btn.setAttribute("aria-pressed",name === choice);
  }
  byId("scope").textContent = filters[choice][1];
  const query = byId("search").value.trim().toLowerCase();
  const matches = group.filter(filters[choice][0]).filter(r => {
    const ids = [r.expected,r.before,r.after,...r.candidates,...r.evidence.map(e => e.page)];
    return [r.id,r.question,r.reason,r.kind,...ids.filter(id => id != null).map(article)]
      .join(" ").toLowerCase().includes(query);
  });
  byId("count").textContent = matches.length + " of " + group.length +
    (group.length === 1 ? " question" : " questions");
  byId("ledger").replaceChildren();
  if (!matches.length) add(byId("ledger"),"p","No matches. Clear the search or choose another filter.");
  matches.forEach((r,i) => { entry(r).open = i === 0; });
}
for (const btn of sets) {
  btn.textContent += " · " + casesFor(btn.dataset.set).length;
  btn.onclick = () => { dataset = btn.dataset.set; render(); };
}
for (const name of Object.keys(filters)) {
  const btn = add(byId("filters"),"button",name);
  btn.dataset.filter = name;
  btn.onclick = () => { choice = name; render(); };
}
byId("search").oninput = render;
render();
</script>
</body>
</html>
"""


def main():
    results = json.loads((ROOT / "automatic-results.json").read_text(encoding="utf-8"))
    payload = {key: results[key] for key in ("details", "titles")}
    data = json.dumps(payload, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    output = ROOT / "automatic.html"
    output.write_text(HTML.replace("__DATA__", data.replace("<", r"\u003c")),
                      encoding="utf-8", newline="\n")
    print(output)


if __name__ == "__main__":
    main()

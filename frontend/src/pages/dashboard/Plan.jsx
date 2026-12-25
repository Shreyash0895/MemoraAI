import { useState } from "react";
import { useData } from "../../context/DataContext.jsx";

const KINDS = [["meal", "Meal"], ["activity", "Activity or walk"], ["visit", "Visit"], ["appointment", "Appointment"], ["other", "Other"]];
const KIND_LABEL = Object.fromEntries(KINDS);
const at12 = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`; };
const prettyDate = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const EMPTY = { title: "", time: "", kind: "meal", repeats: "daily", date: "", note: "" };

export default function Plan() {
  const { patient, routines, dailyMessage, addRoutine, removeRoutine, saveDailyMessage } = useData();
  const [f, setF] = useState(EMPTY);
  const [err, setErr] = useState({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(dailyMessage.active ? dailyMessage.text : "");
  const [msgNote, setMsgNote] = useState("");

  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const daily = routines.filter((r) => r.repeats === "daily");
  const once = routines.filter((r) => r.repeats === "once");

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const x = {};
    if (!f.title.trim()) x.title = "Enter what is planned, like “Lunch” or “Doctor visit”.";
    if (!f.time) x.time = "Choose a time.";
    if (f.repeats === "once" && !f.date) x.date = "Choose a date.";
    else if (f.repeats === "once" && f.date < todayStr()) x.date = "Choose today or a later date.";
    if (f.note.length > 120) x.note = "Keep the note under 120 characters.";
    setErr(x);
    if (Object.keys(x).length) return;
    setBusy(true);
    try {
      await addRoutine({ title: f.title.trim(), time: f.time, kind: f.kind, repeats: f.repeats, date: f.repeats === "once" ? f.date : undefined, note: f.note.trim() });
      setF({ ...EMPTY, kind: f.kind, repeats: f.repeats });
    } catch { /* the error toast explains */ }
    setBusy(false);
  }

  async function saveMessage(text) {
    try { await saveDailyMessage(text); setMsg(text); setMsgNote(text ? "Saved. It shows on the patient screen." : "Message removed."); }
    catch { setMsgNote(""); }
  }

  const row = (r) => (
    <li key={r.id}>
      <span className="when">{r.repeats === "once" ? prettyDate(r.date) : at12(r.time)}</span>
      <div>
        <strong>{r.title}</strong>
        <small>{r.repeats === "once" ? `${at12(r.time)} · ` : ""}{KIND_LABEL[r.kind]}{r.note ? ` · ${r.note}` : ""}</small>
      </div>
      <span />
      <button className="dbtn danger" onClick={() => { if (window.confirm(`Remove “${r.title}”?`)) removeRoutine(r.id); }} aria-label={`Remove ${r.title}`}>Remove</button>
    </li>
  );

  return (
    <>
      <div className="page-h">
        <h1>Daily plan</h1>
        <p>Meals, walks, visits and appointments. They show on {patient.name}’s screen in time order, and the badge can read them out.</p>
      </div>

      <section className="panel">
        <h2>Message for today <span className={dailyMessage.active ? "good" : "muted"}>{dailyMessage.active ? "Showing now" : "Not showing"}</span></h2>
        <div className="field">
          <label htmlFor="dmsg">A short, kind note for {patient.name}</label>
          <input id="dmsg" type="text" maxLength={160} value={msg} onChange={(e) => { setMsg(e.target.value); setMsgNote(""); }} />
          <p className="hint">For example “I’ll visit at 5 pm. Enjoy your walk.” It shows at the top of their screen and disappears by itself after 18 hours.</p>
        </div>
        <div className="btn-row">
          <button className="dbtn primary" onClick={() => saveMessage(msg.trim())} disabled={!msg.trim()}>Save message</button>
          <button className="dbtn" onClick={() => saveMessage("")} disabled={!dailyMessage.active && !msg}>Remove</button>
        </div>
        {msgNote && <p className="note" role="status">{msgNote}</p>}
      </section>

      <div className="cols">
        <section className="panel span-8">
          <h2>What is planned <span className="muted">{routines.length} {routines.length === 1 ? "item" : "items"}</span></h2>
          {routines.length === 0 && <p className="empty">Nothing planned yet. Add meals, a walk, or an appointment using the form.</p>}
          {daily.length > 0 && (<><p className="plan-group">Every day</p><ul className="plan-list">{daily.map(row)}</ul></>)}
          {once.length > 0 && (<><p className="plan-group">One day only</p><ul className="plan-list">{once.map(row)}</ul></>)}
        </section>

        <section className="panel span-4">
          <h2>Add to the plan</h2>
          <form onSubmit={submit} noValidate>
            <div className="field"><label htmlFor="rtitle">What</label>
              <input id="rtitle" type="text" value={f.title} onChange={set("title")} aria-invalid={!!err.title} />
              {err.title && <p className="err" role="alert">{err.title}</p>}</div>
            <div className="field"><label htmlFor="rtime">Time</label>
              <input id="rtime" type="time" value={f.time} onChange={set("time")} aria-invalid={!!err.time} />
              {err.time && <p className="err" role="alert">{err.time}</p>}</div>
            <div className="field"><label htmlFor="rkind">Type</label>
              <select id="rkind" value={f.kind} onChange={set("kind")}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
            <div className="field"><label htmlFor="rrep">How often</label>
              <select id="rrep" value={f.repeats} onChange={set("repeats")}><option value="daily">Every day</option><option value="once">One day only</option></select></div>
            {f.repeats === "once" && (
              <div className="field"><label htmlFor="rdate">Date</label>
                <input id="rdate" type="date" min={todayStr()} value={f.date} onChange={set("date")} aria-invalid={!!err.date} />
                {err.date && <p className="err" role="alert">{err.date}</p>}</div>
            )}
            <div className="field"><label htmlFor="rnote">Note (optional)</label>
              <input id="rnote" type="text" value={f.note} onChange={set("note")} aria-invalid={!!err.note} />
              {err.note ? <p className="err" role="alert">{err.note}</p> : <p className="hint">Like “Dr. Rao, bring the reports”.</p>}</div>
            <button type="submit" className="dbtn primary wide" disabled={busy}>{busy ? "Adding…" : "Add to the plan"}</button>
          </form>
        </section>
      </div>
    </>
  );
}

import { useEffect, useState } from "react";
import { useData } from "../../context/DataContext.jsx";

const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Lets the caregiver connect family members' phones (Telegram) so serious alerts reach them even when this page is closed. */
export default function FamilyAlertsPanel() {
  const { patient, notify, createTelegramLink, removeTelegramChat, sendTestAlert } = useData();
  const tg = notify.telegram;
  const [issued, setIssued] = useState(null); // { link, expiresAt, chatsThen }
  const [now, setNow] = useState(Date.now());
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!issued) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [issued]);
  const left = issued ? Math.max(0, Math.floor((issued.expiresAt - now) / 1000)) : 0;
  useEffect(() => {
    if (!issued) return;
    if (tg.chats.length > issued.chatsThen) { setIssued(null); setMsg("Connected. They will get alerts now."); }
    else if (left === 0) setIssued(null);
  }, [issued, left, tg.chats.length]);

  async function makeLink() {
    setBusy(true); setMsg("");
    try { const r = await createTelegramLink(); setIssued({ ...r, chatsThen: tg.chats.length }); setNow(Date.now()); } catch { /* the error toast explains */ }
    setBusy(false);
  }
  async function test() {
    setBusy(true); setMsg("");
    try {
      const r = await sendTestAlert();
      const sent = r.telegram + r.push;
      setMsg(sent ? `Sent to ${r.telegram} Telegram ${r.telegram === 1 ? "chat" : "chats"}${r.push ? ` and ${r.push} ${r.push === 1 ? "phone" : "phones"}` : ""}. Check that it arrived.` : "Nobody is connected yet, so nothing was sent.");
    } catch { /* the error toast explains */ }
    setBusy(false);
  }

  return (
    <section className="panel span-12">
      <h2>Family alerts <span className={tg.chats.length || notify.pushDevices ? "good" : "muted"}>{tg.chats.length + notify.pushDevices} connected</span></h2>
      <p className="note top0">
        When something serious happens to {patient.name} (an SOS press, a possible fall, leaving the safe zone, or still being worried after calming
        exercises), connected family members get a message with a map link to the last known location, even if this page is closed.
        Alerts include the patient’s name and location, so only add people who should see them.
      </p>

      {!tg.configured ? (
        <div className="notice warnbox" role="status">
          <div>
            <strong>Telegram alerts aren’t set up on this server yet.</strong>
            <ol className="steps">
              <li>In Telegram, open <strong>@BotFather</strong>, send <code>/newbot</code>, and follow the steps. Copy the bot’s <strong>token</strong> and <strong>username</strong>.</li>
              <li>Put them in the project’s <code>.env</code> file as <code>TELEGRAM_BOT_TOKEN=…</code> and <code>TELEGRAM_BOT_USERNAME=…</code>.</li>
              <li>Run <code>docker compose up -d</code>, then reload this page.</li>
            </ol>
          </div>
        </div>
      ) : (
        <div className="cols nested">
          <div className="span-6">
            <h3>Add a family member</h3>
            {issued ? (
              <div className="keybox" role="status">
                <a className="dbtn primary" href={issued.link} target="_blank" rel="noopener noreferrer">Open in Telegram</a>
                <code>{issued.link}</code>
                <p className="note top0">Open this link on the phone of the person to add (or send it to them) and press <strong>Start</strong>. It works once and expires in {mmss(left)}.</p>
              </div>
            ) : (
              <button className="dbtn primary" onClick={makeLink} disabled={busy || tg.chats.length >= 5}>Get a link to share</button>
            )}
            {tg.chats.length >= 5 && <p className="hint">You can connect up to 5 people. Remove someone to add another.</p>}
            {msg && <p className="note" role="status">{msg}</p>}
          </div>

          <div className="span-6">
            <h3>Connected</h3>
            {tg.chats.length === 0 ? <p className="empty">Nobody yet.</p> : (
              <ul className="screens">
                {tg.chats.map((c) => (
                  <li key={c.id}>
                    <div><strong>{c.name}</strong><small>Telegram · added {new Date(c.createdAt).toLocaleDateString()}</small></div>
                    <button className="dbtn danger" onClick={() => { if (window.confirm(`Stop sending alerts to ${c.name}?`)) removeTelegramChat(c.id); }}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
            {notify.pushDevices > 0 && <p className="hint">{notify.pushDevices} {notify.pushDevices === 1 ? "phone is" : "phones are"} also registered for app notifications.</p>}
            <div className="btn-row">
              <button className="dbtn" onClick={test} disabled={busy || (tg.chats.length === 0 && notify.pushDevices === 0)}>Send a test alert</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

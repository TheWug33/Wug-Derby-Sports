import { useState, useMemo, useEffect } from 'react';

// Paste the Apps Script web app URL here once the private Sheet is set up
// (steps are at the top of google/playoff-challenge.gs). While this is blank, the site shows
// "Coming Soon", and ?preview=demo opens a practice form that saves nothing.
const PLAYOFF_API_URL = "";

const SLOTS = [["QB","QB"],["RB1","RB"],["RB2","RB"],["WR1","WR"],["WR2","WR"],["TE","TE"],["K","K"],["DEF","DEF"]];
const POS_NAME = {QB:"Quarterback",RB:"Running Back",WR:"Wide Receiver",TE:"Tight End",K:"Kicker",DEF:"Team Defense"};
const PREVIEW_CODE = new URLSearchParams(window.location.search).get("preview") || "";
export const isPlayoffPreview = !!PREVIEW_CODE;

// Every reply is {ok:true,...} or {ok:false,error}. The body is sent as plain text because
// Google's web apps can't answer the browser's pre-check for JSON requests.
async function call(url, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  let data;
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      ...(body ? {method:"POST", headers:{"Content-Type":"text/plain;charset=utf-8"}, body:JSON.stringify(body)} : {}),
    });
    data = await res.json();
  } catch {
    throw new Error("Couldn't reach the pool. Check your connection and try again.");
  } finally { clearTimeout(timer); }
  if (!data.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data;
}

// Loads the players and whether entries are open. Resolves to null when there's nothing to show yet.
export async function loadPlayoffPool() {
  if (PLAYOFF_API_URL) return call(PLAYOFF_API_URL + "?code=" + encodeURIComponent(PREVIEW_CODE));
  if (PREVIEW_CODE !== "demo") return null;
  const players = await fetch("/playoff-demo-pool.json").then(r => r.json());
  return {demo:true, open:false, testMode:true, cap:300, maxEntries:2, players};
}

const demoEntries = [];
async function send(pool, body) {
  if (!pool.demo) return call(PLAYOFF_API_URL, {...body, code:PREVIEW_CODE});
  if (body.action === "lookup") return {entries: demoEntries.filter(e => e.email === body.email)};
  const at = demoEntries.findIndex(e => e.entryId === body.entryId);
  const entry = {...body, entryNumber: at >= 0 ? demoEntries[at].entryNumber : demoEntries.filter(e => e.email === body.email).length + 1};
  if (at >= 0) demoEntries[at] = entry; else demoEntries.push(entry);
  return {entry};
}

const newId = () => {
  const b = new Uint8Array(16);
  window.crypto.getRandomValues(b);
  return Array.from(b, x => x.toString(16).padStart(2,"0")).join("");
};
const plain = (s) => s.toLowerCase().replace(/[’‘`']/g, "").replace(/[.-]/g, " ");

function PlayerPicker({slot, pos, players, picked, budget, onPick, onClose}) {
  const [query, setQuery] = useState("");
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = before; };
  }, []);
  const words = plain(query).split(/\s+/).filter(Boolean);
  const list = players
    .filter(p => p.pos === pos && p.active && words.every(w => plain(p.name + " " + p.team).includes(w)))
    .sort((a,b) => b.salary - a.salary || a.name.localeCompare(b.name));
  return (
    <div role="dialog" aria-label={"Pick a " + POS_NAME[pos]} style={{position:"fixed",inset:0,zIndex:200,background:"#000",display:"flex",flexDirection:"column"}}>
      <div style={{padding:"14px 16px",borderBottom:"2px solid #1a3a3a",background:"#0a1a1a"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
          <span style={{fontFamily:"var(--F)",fontSize:20,letterSpacing:1,color:"#00c4b4"}}>{POS_NAME[pos].toUpperCase()}</span>
          <span style={{fontSize:13,color:"#5fa89e"}}>${budget} available</span>
        </div>
        <div style={{display:"flex",gap:10}}>
          <input className="form-input" style={{flex:1,minWidth:0,fontSize:16}} placeholder="Search player or team" aria-label="Search player or team" value={query} onChange={e => setQuery(e.target.value)}/>
          <button onClick={onClose} style={{background:"transparent",border:"1px solid #5fa89e",borderRadius:6,color:"#5fa89e",padding:"10px 14px",fontSize:14,cursor:"pointer"}}>Cancel</button>
        </div>
      </div>
      <div style={{flex:1,overflowY:"auto"}}>
        {list.length === 0 && <div style={{padding:24,color:"#5fa89e",textAlign:"center"}}>No matches</div>}
        {list.map(p => {
          const elsewhere = Object.entries(picked).some(([s,id]) => s !== slot && id === p.id);
          const over = p.salary > budget;
          return (
            <button key={p.id} disabled={elsewhere} onClick={() => onPick(p.id)} style={{
              display:"flex",width:"100%",justifyContent:"space-between",alignItems:"center",gap:12,padding:"14px 18px",
              background:picked[slot]===p.id?"rgba(0,196,180,.12)":"transparent",border:"none",borderBottom:"1px solid #1a3a3a",
              color:elsewhere?"#4a6a6a":"#fff",fontFamily:"var(--B)",fontSize:16,textAlign:"left",cursor:elsewhere?"default":"pointer",
            }}>
              <span>{p.name} {p.team && <span style={{color:"#5fa89e",fontSize:13}}>{p.team}</span>}{elsewhere && <span style={{fontSize:12}}> - on your team</span>}</span>
              <span style={{fontWeight:700,color:elsewhere?"#4a6a6a":over?"#e84545":"#ffd700"}}>${p.salary}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function PlayoffEntryForm({pool, deadline}) {
  const [step, setStep] = useState("signin"); // signin -> choose -> team -> done
  const [who, setWho] = useState({name:"",email:"",pin:""});
  const [entries, setEntries] = useState([]);
  const [entryId, setEntryId] = useState("");
  const [teamName, setTeamName] = useState("");
  const [roster, setRoster] = useState({});
  const [picking, setPicking] = useState(null);
  const [saved, setSaved] = useState(null);
  const [removed, setRemoved] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const byId = useMemo(() => Object.fromEntries(pool.players.map(p => [p.id, p])), [pool]);
  const used = SLOTS.reduce((sum,[s]) => sum + (byId[roster[s]]?.salary || 0), 0);
  const left = pool.cap - used;
  const openSpots = SLOTS.filter(([s]) => !roster[s]).length;
  const go = (s) => { setError(""); setStep(s); window.scrollTo(0,0); };
  const run = async (fn) => {
    setError(""); setBusy(true);
    try { await fn(); } catch (e) { setError(e.message); }
    setBusy(false);
  };

  const editEntry = (e) => {
    const kept = {}, gone = [];
    SLOTS.forEach(([s]) => { const p = byId[e.roster[s]]; if (p && p.active) kept[s] = p.id; else if (e.roster[s]) gone.push(e.roster[s]); });
    setEntryId(e.entryId); setTeamName(e.teamName); setRoster(kept); setRemoved(gone); go("team");
  };
  const newEntry = () => { setEntryId(newId()); setTeamName(""); setRoster({}); setRemoved([]); go("team"); };

  const signIn = () => {
    const email = who.email.trim().toLowerCase(), name = who.name.trim();
    if (!name) return setError("Please enter your name.");
    if (!/^\S+@\S+\.\S+$/.test(email)) return setError("Please enter a valid email.");
    if (!/^\d{4,8}$/.test(who.pin)) return setError("Your PIN must be 4 to 8 digits.");
    run(async () => {
      const {entries:mine} = await send(pool, {action:"lookup", email, pin:who.pin});
      setWho({...who, name, email}); setEntries(mine);
      if (mine.length) go("choose"); else newEntry();
    });
  };

  const save = () => {
    if (!teamName.trim()) return setError("Please enter a team name.");
    run(async () => {
      const {entry} = await send(pool, {action:"save", ...who, entryId, teamName:teamName.trim(), roster});
      setSaved(entry);
      setEntries(list => list.some(e => e.entryId === entry.entryId) ? list.map(e => e.entryId === entry.entryId ? entry : e) : [...list, entry]);
      go("done");
    });
  };

  const problem = error && <div className="error-msg" role="alert">{error}</div>;

  if (new Date() >= deadline) return <div className="card"><div style={{padding:24,textAlign:"center",color:"#ffd700"}}>Entries are closed. The first game has kicked off.</div></div>;

  const banner = !pool.open && (
    <div style={{border:"1px dashed #ffd700",borderRadius:6,color:"#ffd700",padding:"10px 14px",fontSize:13,marginBottom:16}}>
      {pool.demo ? "Practice form using last year's players. Nothing you enter here is saved." : "Test mode. Entries aren't open to everyone yet, but anything you save here is real."}
    </div>
  );

  if (step === "signin") return (
    <div>
      {banner}
      <div className="form-section">
        <div className="form-section-hdr"><span>ENTER OR EDIT YOUR TEAM</span></div>
        <div className="form-group">
          <label className="form-label" htmlFor="po-name">Your Name</label>
          <input id="po-name" className="form-input" style={{fontSize:16}} autoComplete="name" value={who.name} onChange={e => setWho({...who,name:e.target.value})} placeholder="First and last name"/>
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="po-email">Email</label>
          <input id="po-email" className="form-input" style={{fontSize:16}} type="email" autoComplete="email" value={who.email} onChange={e => setWho({...who,email:e.target.value})} placeholder="your@email.com"/>
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="po-pin">PIN</label>
          <input id="po-pin" className="form-input" style={{fontSize:16}} type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={who.pin} onChange={e => setWho({...who,pin:e.target.value.replace(/\D/g,"")})} onKeyDown={e => e.key==="Enter" && !busy && signIn()} placeholder="4 to 8 digits"/>
          <div style={{fontSize:12,color:"#5fa89e",marginTop:8,lineHeight:1.5}}>First time? Make one up and remember it. You'll need it to edit your team and make moves.</div>
        </div>
      </div>
      {problem}
      <button className="submit-btn" onClick={signIn} disabled={busy}>{busy ? "CHECKING..." : "CONTINUE"}</button>
    </div>
  );

  if (step === "choose") return (
    <div>
      {banner}
      {entries.map(e => (
        <div className="card" key={e.entryId}>
          <div className="chdr">{e.teamName}<span style={{marginLeft:"auto",fontSize:12,fontFamily:"var(--B)",letterSpacing:0,color:e.paid?"#00c4b4":"#ffd700"}}>{e.paid ? "Paid" : "Payment not marked yet"}</span></div>
          <button className="dcta" style={{borderTop:"none"}} onClick={() => editEntry(e)}>EDIT ENTRY {e.entryNumber}</button>
        </div>
      ))}
      {entries.length < pool.maxEntries
        ? <button className="submit-btn" onClick={newEntry}>ADD A SECOND ENTRY</button>
        : <div style={{fontSize:13,color:"#5fa89e",textAlign:"center"}}>You have both of your entries.</div>}
    </div>
  );

  if (step === "done") return (
    <div className="success-screen" style={{padding:"24px 0"}}>
      <div className="success-icon" style={{fontSize:56,marginBottom:8}}>🏆</div>
      <div className="success-title" style={{fontSize:40}}>{pool.demo ? "THAT'S HOW IT WORKS" : "TEAM SAVED"}</div>
      <div className="success-sub" style={{marginBottom:20}}>
        {pool.demo ? "On the real form, your team would now be saved." : "You can change it as often as you want until Saturday, January 16 at 4:30 PM ET."}
      </div>
      <div className="card" style={{textAlign:"left"}}>
        <div className="chdr">{saved.teamName}<span style={{marginLeft:"auto",color:"#ffd700"}}>${used}</span></div>
        {SLOTS.map(([s,pos]) => (
          <div key={s} className="srow" style={{fontSize:14}}>
            <span><span className="hns" style={{display:"inline-block",width:44,color:"#5fa89e"}}>{pos}</span>{byId[saved.roster[s]]?.name}</span>
            <span style={{color:"#ffd700",fontWeight:600}}>${byId[saved.roster[s]]?.salary}</span>
          </div>
        ))}
      </div>
      {!pool.demo && !saved.paid && <div style={{fontSize:14,color:"#fff",lineHeight:1.6,marginBottom:16}}>Entry is $50. Zelle to <strong>scott.wbeverly@gmail.com</strong> before the deadline.</div>}
      <button className="submit-btn" onClick={() => go("choose")}>MY ENTRIES</button>
    </div>
  );

  return (
    <div>
      {banner}
      {removed.length > 0 && <div className="error-msg">No longer available: {removed.join(", ")}. Please pick a replacement.</div>}
      <div className="cap-bar-wrap" style={{position:"sticky",top:72,zIndex:50}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",marginBottom:8}}>
          <span style={{fontFamily:"var(--F)",fontSize:22,letterSpacing:1,color:left<0?"#e84545":"#00c4b4"}}>{left < 0 ? `$${-left} OVER THE CAP` : `$${left} LEFT`}</span>
          <span style={{fontSize:13,color:"#5fa89e"}}>{openSpots > 0 && left >= 0 ? `About $${Math.floor(left/openSpots)} per open spot` : `$${used} of $${pool.cap}`}</span>
        </div>
        <div className="cap-bar-track"><div className="cap-bar-fill" style={{width:Math.min(100,used/pool.cap*100)+"%",background:left<0?"#e84545":"#00c4b4"}}/></div>
      </div>
      <div className="form-section">
        <div className="form-group">
          <label className="form-label" htmlFor="po-team">Team Name</label>
          <input id="po-team" className="form-input" style={{fontSize:16}} maxLength={40} value={teamName} onChange={e => setTeamName(e.target.value)} placeholder="Shown on the standings"/>
        </div>
      </div>
      <div className="card">
        {SLOTS.map(([s,pos],i) => {
          const p = byId[roster[s]];
          return (
            <button key={s} aria-label={(p ? "Change " : "Pick ") + POS_NAME[pos] + (p ? ", " + p.name : "")} onClick={() => setPicking([s,pos])} style={{
              display:"flex",width:"100%",alignItems:"center",gap:12,padding:"14px 16px",background:"transparent",border:"none",
              borderTop:i?"1px solid #1a3a3a":"none",color:"#fff",fontFamily:"var(--B)",fontSize:16,textAlign:"left",cursor:"pointer",
            }}>
              <span style={{fontFamily:"var(--F)",fontSize:18,width:40,color:"#5fa89e"}}>{pos}</span>
              <span style={{flex:1,color:p?"#fff":"#00c4b4"}}>{p ? p.name : "Tap to pick"} {p && <span style={{fontSize:13,color:"#5fa89e"}}>{p.team}</span>}</span>
              {p && <span style={{fontWeight:700,color:"#ffd700"}}>${p.salary}</span>}
            </button>
          );
        })}
      </div>
      {problem}
      <button className="submit-btn" onClick={save} disabled={busy || openSpots > 0 || left < 0} style={{opacity:busy||openSpots>0||left<0?.5:1}}>
        {busy ? "SAVING..." : openSpots > 0 ? `${openSpots} SPOT${openSpots===1?"":"S"} TO FILL` : left < 0 ? "OVER THE CAP" : "SAVE MY TEAM"}
      </button>
      {picking && <PlayerPicker slot={picking[0]} pos={picking[1]} players={pool.players} picked={roster}
        budget={left + (byId[roster[picking[0]]]?.salary || 0)}
        onPick={id => { setRoster({...roster,[picking[0]]:id}); setPicking(null); }} onClose={() => setPicking(null)}/>}
    </div>
  );
}

import { useState } from "react";
import { ArrowRight, CheckCircle2, CalendarDays, RotateCcw } from "lucide-react";
export default function DemoFlow({data,selection,onSelection}) {
 const [option,setOption]=useState(data.options[0]);
 const [slot,setSlot]=useState(data.slots[0]);
 const [done,setDone]=useState(false);
 function submit(e){e.preventDefault();setDone(true);}
 return <div className="demo-form" id="demo">
 <div className="demo-form-heading"><span className="demo-icon"><CalendarDays size={23}/></span><div><h3>{data.demo}</h3><p>Interactive prototype · sample data only</p></div></div>
 {done?<div className="demo-result" role="status"><CheckCircle2 size={38}/><h3>Sample request created</h3><p>{selection} · {option} · {slot}</p><p>This illustrates the customer journey. No information was sent, no slot was reserved and no personal data was collected.</p><button className="demo-btn secondary" onClick={()=>setDone(false)}><RotateCcw size={17}/> Try another request</button></div>:<form onSubmit={submit}>
 <label>Choose a service<select value={selection} onChange={e=>onSelection(e.target.value)}>{data.services.map(([name])=><option key={name}>{name}</option>)}</select></label>
 <label>{data.detail}<select value={option} onChange={e=>setOption(e.target.value)}>{data.options.map(o=><option key={o}>{o}</option>)}</select></label>
 <fieldset><legend>Sample time preference</legend><div className="demo-slots">{data.slots.map(t=><button key={t} type="button" aria-pressed={slot===t} className={slot===t?"selected":""} onClick={()=>setSlot(t)}>{t}</button>)}</div></fieldset>
 <button type="submit" className="demo-btn">Preview request <ArrowRight size={19}/></button><small>No actual bookings, messages or payments are made.</small>
 </form>}
 </div>;
}

import { ArrowUpRight, Menu, X } from "lucide-react";
import { useState } from "react";
export default function DemoHeader({data}) {
 const [open,setOpen]=useState(false);
 return <><div className="demo-notice">REV WEB concept • Fictional business • No real bookings or enquiries</div><header className="demo-header"><a className="demo-brand" href="#home"><span className="demo-mark">{data.mark}</span><span>{data.brand}<small>{data.industry}</small></span></a><button className="demo-menu" onClick={()=>setOpen(!open)} aria-label={open?"Close navigation":"Open navigation"} aria-expanded={open}>{open?<X/>:<Menu/>}</button><nav className={open?"demo-nav is-open":"demo-nav"}>{[["Services","#services"],["How it works","#workflow"],["Try the demo","#demo"]].map(([label,href])=><a key={href} href={href} onClick={()=>setOpen(false)}>{label}</a>)}</nav><a className="demo-navcta" href="#demo">{data.industry==="Roofing & Building"?"Request a quote":"Request an appointment"} <ArrowUpRight size={17}/></a></header></>;
}

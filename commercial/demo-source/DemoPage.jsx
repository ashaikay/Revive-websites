import { useState } from "react";
import { ArrowRight, ArrowUpRight, Check, Layers3, CalendarDays, MessageSquare, ShieldCheck, Sparkles } from "lucide-react";
import DemoHeader from "./DemoHeader";
import DemoFlow from "./DemoFlow";
const serviceIcons=[Layers3,CalendarDays,MessageSquare];
export default function DemoPage({data}) {
 const [selection,setSelection]=useState(data.services[0][0]);
 function choose(name){setSelection(name);}
 const photo="https://images.pexels.com/photos/"+data.image+"/pexels-photo-"+data.image+".jpeg?auto=compress&cs=tinysrgb&w=1500";
 return <div className="demo-site" id="home"><DemoHeader data={data}/>
 <main>
 <section className="demo-hero"><div className="demo-hero-copy"><div className="demo-kicker"><span/> {data.industry} website concept</div><h1>{data.headline}</h1><p>{data.sub}</p><a href="#demo" className="demo-btn">{data.cta}<ArrowRight size={19}/></a><a className="demo-textlink" href="#services">Explore services <ArrowUpRight size={17}/></a><div className="demo-hero-features"><span><Check size={16}/> Mobile friendly</span><span><Check size={16}/> Clear customer journey</span></div></div>
 <div className="demo-hero-visual"><img src={photo} alt={data.alt} width="1500" height="1000"/><div className="demo-floating"><span className="demo-icon"><Sparkles size={21}/></span><div><strong>Smart enquiry journey</strong><small>Designed to reduce admin</small></div></div></div></section>
 <section className="demo-services" id="services"><div className="demo-section-title"><div><p className="demo-kicker">Explore our services</p><h2>Find the right next step.</h2></div><p>See how a business can make its services easier to discover and enquire about.</p></div>
 <div className="demo-service-grid">{data.services.map(([name,desc],i)=>{const Icon=serviceIcons[i];return <article className="demo-service" key={name}><div className="demo-icon"><Icon size={25}/></div><h3>{name}</h3><p>{desc}</p><a href="#demo" onClick={()=>choose(name)}>Explore request <ArrowUpRight size={17}/></a></article>})}</div></section>
 <section className="demo-workflow" id="workflow"><div className="demo-workflow-copy"><p className="demo-kicker">Behind the website</p><h2>Less admin.<br/>A better customer journey.</h2><p>See the potential for a connected website and business system. These are example automations, not live integrations.</p><div className="demo-steps">{data.workflow.map((step,i)=><div key={step}><span>{i+1}</span><strong>{step}</strong><Check size={17}/></div>)}</div></div><DemoFlow key={selection} data={data} selection={selection} onSelection={setSelection}/></section>
 <section className="demo-bottom"><div><ShieldCheck size={26}/><h2>A website that works for your business.</h2><p>Tailor this concept to your branding, services and processes with REV WEB.</p></div><a href="/#quote" className="demo-btn">Discuss your website <ArrowUpRight size={18}/></a></section>
 </main><footer className="demo-footer"><div><strong>{data.brand}</strong><p>Fictional website demonstration by REV WEB. Stock imagery illustrates the concept; it does not depict an actual client business.</p></div><div><a href="/">REV WEB</a> · <a href={data.photo}>Photo credit</a></div></footer></div>;
}

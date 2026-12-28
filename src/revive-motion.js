(() => {
  "use strict";

  const reduced = window.matchMedia(
    "(prefers-reduced-motion: reduce)"
  ).matches;

  const canvas = document.getElementById("revive-neural-sphere");
  const scene = canvas?.parentElement;

  if (canvas && scene) {
    const ctx = canvas.getContext("2d");

    if (ctx) {
      const count = 240;
      const points = Array.from({length: count}, (_, i) => {
        const y = 1 - 2 * (i + .5) / count;
        const a = i * 2.399963;
        const r = Math.sqrt(1 - y * y);
        return [r * Math.cos(a), y, r * Math.sin(a)];
      });

      const links = [];

      for (let i = 0; i < count; i++) {
        for (let j = i + 1; j < count; j++) {
          const a = points[i], b = points[j];

          if (Math.hypot(
            a[0]-b[0], a[1]-b[1], a[2]-b[2]
          ) < .29) {
            links.push([i,j]);
          }
        }
      }

      let mx = 0, my = 0, sx = 0, sy = 0;
      let visible = true;
      let frame = 0;
      let last = 0;
      let angle = 0;

      if (!reduced) {
        scene.addEventListener("pointermove", e => {
          if (e.pointerType === "touch") return;
          const r = scene.getBoundingClientRect();
          mx = (e.clientX-r.left-r.width/2)/r.width;
          my = (e.clientY-r.top-r.height/2)/r.height;
        });

        scene.addEventListener("pointerleave", () => {
          mx = 0;
          my = 0;
        });
      }

      // Phones have no mouse: swipe sideways to spin the globe.
      let touchX = null, spin = 0;

      scene.addEventListener("pointerdown", e => {
        if (e.pointerType === "touch") {
          touchX = e.clientX;
          spin = 0;
        }
      });

      scene.addEventListener("pointermove", e => {
        if (touchX === null || e.pointerType !== "touch") return;
        spin = (touchX - e.clientX) * .008;
        angle += spin;
        touchX = e.clientX;
      });

      for (const end of ["pointerup", "pointercancel"]) {
        scene.addEventListener(end, () => {
          touchX = null;
          if (reduced) spin = 0;
        });
      }

      function draw(ms) {
        frame = 0;

        const w = canvas.clientWidth;
        const h = canvas.clientHeight;

        if (!w || !h) return;

        const d = Math.min(window.devicePixelRatio || 1, 2);

        if (
          canvas.width !== Math.round(w*d) ||
          canvas.height !== Math.round(h*d)
        ) {
          canvas.width = Math.round(w*d);
          canvas.height = Math.round(h*d);
        }

        ctx.setTransform(d,0,0,d,0,0);
        ctx.clearRect(0,0,w,h);

        // "Reduce Motion" phones get a slow, gentle turn instead of a frozen globe.
        if (touchX === null) {
          angle += last ? Math.min(ms-last,50)*(reduced ? .00015 : .00045) : 0;
          angle += spin;
          spin *= .95;
        }

        if (!reduced) {
          sx += (mx-sx)*.06;
          sy += (my-sy)*.06;
        }

        last = ms;

        const t = angle;
        const R = Math.min(w*.30,h*.32);
        const cx = w/2, cy = h/2;

        const glow = ctx.createRadialGradient(
          cx,cy,0,cx,cy,R*1.7
        );

        glow.addColorStop(0,"#2563eb55");
        glow.addColorStop(.6,"#4338ca33");
        glow.addColorStop(1,"#05091600");

        ctx.fillStyle = glow;
        ctx.fillRect(0,0,w,h);

        ctx.strokeStyle = "#35518a28";
        ctx.lineWidth = .6;

        for (let x=0; x<w; x+=36) {
          ctx.beginPath();
          ctx.moveTo(x,0);
          ctx.lineTo(x,h);
          ctx.stroke();
        }

        for (let y=0; y<h; y+=36) {
          ctx.beginPath();
          ctx.moveTo(0,y);
          ctx.lineTo(w,y);
          ctx.stroke();
        }

        const p = points.map(([x,y,z]) => {
          const a=t+sx, b=.35+sy;

          let X=x*Math.cos(a)-z*Math.sin(a);
          let Z=x*Math.sin(a)+z*Math.cos(a);
          let Y=y*Math.cos(b)-Z*Math.sin(b);

          Z=y*Math.sin(b)+Z*Math.cos(b);

          const s=R*3.8/(3.8-Z);

          return [cx+X*s,cy+Y*s,Z];
        });

        for (const [i,j] of links) {
          const a=p[i], b=p[j];
          const opacity=.1+.36*(a[2]+b[2]+2)/4;

          ctx.strokeStyle=`rgba(82,185,255,${opacity})`;
          ctx.beginPath();
          ctx.moveTo(a[0],a[1]);
          ctx.lineTo(b[0],b[1]);
          ctx.stroke();
        }

        for (const [x,y,z] of [...p].sort((a,b)=>a[2]-b[2])) {
          ctx.fillStyle=z>.2?"#a5f3fc":"#6574db";
          ctx.globalAlpha=.35+.65*(z+1)/2;
          ctx.beginPath();
          ctx.arc(x,y,1.1+(z+1)*.65,0,Math.PI*2);
          ctx.fill();
        }

        ctx.globalAlpha=1;

        for (let k=0;k<3;k++) {
          ctx.save();
          ctx.translate(cx,cy);
          ctx.rotate(t*.6+k*Math.PI/3);

          ctx.strokeStyle=k===1?"#a78bfa88":"#38bdf888";
          ctx.beginPath();
          ctx.ellipse(0,0,R*1.36,R*.48,0,0,Math.PI*2);
          ctx.stroke();

          const a=t*3+k*2;

          ctx.fillStyle="#cffafe";
          ctx.shadowColor="#22d3ee";
          ctx.shadowBlur=15;
          ctx.beginPath();
          ctx.arc(
            Math.cos(a)*R*1.36,
            Math.sin(a)*R*.48,
            3,0,Math.PI*2
          );
          ctx.fill();
          ctx.restore();
        }

        ctx.font="bold 36px Arial";
        ctx.textAlign="center";
        ctx.fillStyle="#ffffff";
        ctx.shadowColor="#38bdf8";
        ctx.shadowBlur=18;
        ctx.fillText("AI",cx,cy+12);
        ctx.shadowBlur=0;

        if (visible && !document.hidden) {
          frame=requestAnimationFrame(draw);
        }
      }

      function resume() {
        if (!frame && visible && !document.hidden) {
          last=0;
          frame=requestAnimationFrame(draw);
        }
      }

      if ("IntersectionObserver" in window) {
        new IntersectionObserver(entries => {
          visible=entries[0].isIntersecting;

          if (visible) resume();
          else if (frame) {
            cancelAnimationFrame(frame);
            frame=0;
          }
        }).observe(scene);
      }

      document.addEventListener("visibilitychange", () => {
        if (document.hidden && frame) {
          cancelAnimationFrame(frame);
          frame=0;
        } else {
          resume();
        }
      });

      if ("ResizeObserver" in window) {
        new ResizeObserver(resume).observe(scene);
      }

      resume();
    }
  }

  // Shared mouse-responsive lighting across commercial cards.
  document.querySelectorAll(
    ".service-card, .pricing-card, .care-card, .addon-card"
  ).forEach(card => {
    card.classList.add("revive-interactive-card");

    if (getComputedStyle(card).position === "static") {
      card.style.position = "relative";
    }

    if (!reduced) {
      card.addEventListener("pointermove", e => {
        const r=card.getBoundingClientRect();

        card.style.setProperty("--revive-x",`${e.clientX-r.left}px`);
        card.style.setProperty("--revive-y",`${e.clientY-r.top}px`);
      });
    }
  });

  // Alternating cinematic entrances.
  if (!reduced && "IntersectionObserver" in window) {
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;

        entry.target.classList.add(
          entry.target.dataset.reviveDirection === "left"
            ? "revive-motion-left"
            : "revive-motion-right"
        );

        observer.unobserve(entry.target);
      });
    }, {threshold: .15});

    document.querySelectorAll(
      ".section-header, .service-card, .pricing-card"
    ).forEach((element,i) => {
      element.dataset.reviveDirection=i%2?"right":"left";
      observer.observe(element);
    });
  }
})();
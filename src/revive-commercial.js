document.addEventListener("DOMContentLoaded", () => {
  const packages = [...document.querySelectorAll(".rv-package")];
  const extras = [...document.querySelectorAll("[data-extra]")];
  const care = [...document.querySelectorAll('[name="rv-care"]')];
  const form = document.getElementById("quote-form");

  if (!packages.length) return;

  let selected = packages[0];

  const money = n => new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2
  }).format(n);

  function showState(name,text) {
    const label = document.querySelector(`[data-state="${name}"]`);
    label.textContent = text || "Optional";
    label.classList.toggle("is-set", Boolean(text));
  }

  function calculate() {
    const chosen = extras.filter(e => e.checked);
    const total = Number(selected.dataset.price) +
      chosen.reduce((sum,e) => sum + Number(e.dataset.price),0);

    const monthly = Number(care.find(e => e.checked)?.value || 0);

    document.getElementById("rv-total").textContent = money(total);
    document.getElementById("rv-monthly").textContent = money(monthly);
    document.getElementById("rv-deposit").textContent = money(total / 2);

    // Closed groups still show what was picked.
    const social = chosen.find(e => e.name === "rv-social");
    const tools = chosen.filter(e => e.name !== "rv-social");
    const added = list => list.length ? "+" + money(list.reduce((sum,e) => sum + Number(e.dataset.price),0)) : "";
    showState("extras", added(tools));
    showState("social", added(social ? [social] : []));
    showState("care", monthly ? money(monthly) + "/mo" : "");
    showState("leads", document.getElementById("rv-leads").checked ? "Added" : "");

    return {total,monthly,chosen};
  }

  function selectPackage(button) {
    selected = button;
    packages.forEach(p => {
      p.setAttribute("aria-pressed", String(p === button));
    });

    calculate();
  }

  function updateExtras(changed) {
    const brand = extras.find(e => e.dataset.extra === "brand_pack");
    const included = ["logo","flyer","business_cards","favicon"];

    if (changed?.dataset.extra === "brand_pack" && brand.checked) {
      extras.forEach(e => {
        if (included.includes(e.dataset.extra)) e.checked = false;
      });
    } else if (changed?.checked && included.includes(changed.dataset.extra)) {
      brand.checked = false;
    }

    calculate();
  }

  packages.forEach(p => p.addEventListener("click", () => selectPackage(p)));
  extras.forEach(e => e.addEventListener("change", () => updateExtras(e)));
  document.querySelector('[name="rv-social"]:not([data-extra])').addEventListener("change", calculate);
  care.forEach(e => e.addEventListener("change", calculate));

  document.querySelectorAll(".rv-add").forEach(button => {
    button.addEventListener("click", () => {
      const extra = extras.find(e => e.dataset.extra === button.dataset.add);

      if (extra) {
        extra.checked = true;
        updateExtras(extra);
      }

      document.getElementById("pricing").scrollIntoView({
        behavior: "smooth"
      });
    });
  });

  document.getElementById("rv-leads").addEventListener("change", calculate);

  // Menu links such as Care Plans open the group they point to.
  function openLinkedGroup() {
    const target = document.getElementById(location.hash.slice(1));
    if (target?.matches("details.rv-option-group")) target.open = true;
  }
  window.addEventListener("hashchange", openLinkedGroup);
  document.querySelectorAll('a[href="#care-plans"],a[href="#social-media"],a[href="#lead-generation"]').forEach(link => {
    link.addEventListener("click", () => { document.querySelector(link.getAttribute("href")).open = true; });
  });
  openLinkedGroup();

  function setField(name,value) {
    const field = form?.querySelector(`[name="${name}"]`);

    if (!field) return;

    if (field.tagName === "SELECT" &&
        ![...field.options].some(o => o.value === value)) return;

    field.value = value;
    field.dispatchEvent(new Event("change",{bubbles:true}));
  }

  // Product interest only: reuse existing quote type values and never calculate a price.
  document.querySelectorAll("[data-rev-interest]").forEach(link => {
    link.addEventListener("click", () => {
      if (!form) return;
      setField("project_type", link.dataset.projectType);
      const details = form.querySelector('[name="project_details"]');
      if (details) {
        const note = "REV interest: " + link.dataset.revInterest + " (" + (link.dataset.revStatus || "coming soon; no price or commitment") + ").";
        if (!details.value.includes(note)) details.value = [note, details.value.trim()].filter(Boolean).join("\n");
      }
      for (const [name,value] of Object.entries({page_count:"not_applicable",budget:"discuss",selected_package:"unsure",payment_option:"discuss",maintenance_plan:"none"})) {
        if (!form.querySelector(`[name="${name}"]`)?.value) setField(name,value);
      }
    });
  });

  const leadInterest = document.getElementById("rv-leads");
  const interestNote = "REV lead generation: interest only, excluded from pricing.";
  document.getElementById("rv-leads-only").addEventListener("click", () => {
    if (!form) return;
    const details = form.querySelector('[name="project_details"]');
    const notes = details.value.replace(/\[REVIVE PACKAGE\][\s\S]*?\[END PACKAGE\]\s*/g,"").trim();
    details.value = ["[REVIVE PACKAGE]",interestNote,"[END PACKAGE]",notes].join("\n");
    setField("project_type","lead_generation");
    setField("selected_package","unsure");
    setField("page_count","not_applicable");
    setField("budget","discuss");
    setField("payment_option","discuss");
    setField("maintenance_plan","none");
    form.querySelectorAll('[name="design_addons"]').forEach(e => { e.checked=false; });
    document.getElementById("quote").scrollIntoView({behavior:"smooth"});
  });

  document.getElementById("rv-request").addEventListener("click", () => {
    if (!form) return;

    const {total,monthly,chosen} = calculate();

    if (total === 0) {
      alert("Please choose a design or social media service.");
      return;
    }

    const campaign = chosen.find(e => e.name === "rv-social");
    const type = selected.dataset.package;
    const website = ["starter","business","growth","custom"].includes(type);

    setField("selected_package", website ? type : "unsure");
    setField("project_type", website ? "new" : type);

    if (!website) setField("page_count","not_applicable");
    if (type === "starter") setField("page_count","2-3");
    if (type === "business") setField("page_count","6-10");
    if (type === "growth") setField("page_count","10+");

    if (type === "custom") setField("page_count","");
    const careField = form.querySelector('[name="maintenance_plan"]');

    if (careField?.tagName === "SELECT") {
      setField("maintenance_plan", ({
        0:"none",39:"care_starter",79:"care_growth",149:"care_pro"
      })[monthly]);
    }

    const chosenNames = chosen.map(e => e.dataset.extra);

    form.querySelectorAll('[name="design_addons"]').forEach(e => {
      e.checked = chosenNames.includes(e.value);
    });

    const details = form.querySelector('[name="project_details"]');

    if (details) {
      const existing = details.value.replace(
        /\[REVIVE PACKAGE\][\s\S]*?\[END PACKAGE\]\s*/g,""
      ).trim();

      details.value = [
        "[REVIVE PACKAGE]",
        "Selection v1: " + JSON.stringify({tier:type,addons:chosenNames}),
        "Solution: " + type,
        ...(leadInterest.checked ? [interestNote] : []),
        "Extras: " + (chosenNames.join(", ") || "None"),
        ...(campaign ? ["Social campaign: " + campaign.parentElement.textContent.trim().replace(/\s+/g," ")] : []),
        "Estimated project: " + money(total),
        "Monthly support: " + money(monthly),
        "Subject to final scope and approval.",
        "[END PACKAGE]",
        existing
      ].join("\n");
    }

    document.getElementById("quote").scrollIntoView({
      behavior:"smooth"
    });
  });

  calculate();
});

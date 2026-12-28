document.addEventListener("DOMContentLoaded", () => {
  // The package builder and the quote form are on different pages, so choices travel in sessionStorage.
  const STORE = "rev_web_quote";
  const form = document.getElementById("quote-form");

  function saveForQuote(choice) {
    try { sessionStorage.setItem(STORE, JSON.stringify(choice)); } catch { /* The form still opens, just not filled in. */ }
  }

  if (form) initQuotePrefill();
  initInterestLinks();
  initBuilder();

  // =============================================
  // QUOTE PAGE: fill in what the visitor already chose
  // =============================================
  function initQuotePrefill() {
    const noWebsite = {page_count:"not_applicable",budget:"discuss",selected_package:"unsure",payment_option:"discuss",maintenance_plan:"none"};
    const topics = {
      website: {fields:{project_type:"new"}},
      trades: {fields:{project_type:"new"}, note:"Came from the trades page."},
      automation: {fields:{project_type:"business_automation"}, defaults:noWebsite},
      leads: {fields:{project_type:"lead_generation"}, defaults:noWebsite}
    };

    function setField(name,value) {
      const field = form.querySelector(`[name="${name}"]`);

      if (!field) return;

      if (field.tagName === "SELECT" &&
          ![...field.options].some(o => o.value === value)) return;

      field.value = value;
      field.dispatchEvent(new Event("change",{bubbles:true}));
    }

    function apply(choice) {
      for (const [name,value] of Object.entries(choice.fields || {})) setField(name,value);
      for (const [name,value] of Object.entries(choice.defaults || {})) {
        if (!form.querySelector(`[name="${name}"]`)?.value) setField(name,value);
      }

      if (choice.addons) {
        form.querySelectorAll('[name="design_addons"]').forEach(e => { e.checked = choice.addons.includes(e.value); });
      }

      const details = form.querySelector('[name="project_details"]');
      if (choice.package) {
        const existing = details.value.replace(/\[REVIVE PACKAGE\][\s\S]*?\[END PACKAGE\]\s*/g,"").trim();
        details.value = ["[REVIVE PACKAGE]",...choice.package,"[END PACKAGE]",existing].join("\n");
      }
      if (choice.note && !details.value.includes(choice.note)) {
        details.value = [choice.note, details.value.trim()].filter(Boolean).join("\n");
      }

      const summary = document.getElementById("quote-summary");
      if (summary && choice.summary) {
        summary.textContent = choice.summary;
        summary.hidden = false;
      }
    }

    function load() {
      let choice = null;
      try {
        choice = JSON.parse(sessionStorage.getItem(STORE));
        sessionStorage.removeItem(STORE);
      } catch { /* Nothing saved. */ }
      choice = choice || topics[new URLSearchParams(location.search).get("for")];
      if (choice) apply(choice);
    }

    load();
    // Coming back to this page with the browser's back button keeps the form, so apply any new choice.
    window.addEventListener("pageshow", e => { if (e.persisted) load(); });
  }

  // Product interest only: reuse existing quote type values and never calculate a price.
  function initInterestLinks() {
    document.querySelectorAll("[data-rev-interest]").forEach(link => {
      link.addEventListener("click", () => saveForQuote({
        fields: {project_type: link.dataset.projectType},
        defaults: {page_count:"not_applicable",budget:"discuss",selected_package:"unsure",payment_option:"discuss",maintenance_plan:"none"},
        note: "REV interest: " + link.dataset.revInterest + " (" + link.dataset.revStatus + ")."
      }));
    });
  }

  // =============================================
  // WEBSITES PAGE: package builder
  // =============================================
  function initBuilder() {
    const packages = [...document.querySelectorAll(".rv-package")];
    const extras = [...document.querySelectorAll("[data-extra]")];
    const care = [...document.querySelectorAll('[name="rv-care"]')];

    if (!packages.length) return;

    const leadInterest = document.getElementById("rv-leads");
    const interestNote = "REV lead generation: interest only, excluded from pricing.";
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
      showState("leads", leadInterest.checked ? "Added" : "");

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
    leadInterest.addEventListener("change", calculate);

    // Links such as #care-plans open the group they point to.
    function openLinkedGroup() {
      const target = document.getElementById(location.hash.slice(1));
      if (!target?.matches("details.rv-option-group")) return;
      target.open = true;
      target.scrollIntoView({block:"center"});
    }
    window.addEventListener("hashchange", openLinkedGroup);
    openLinkedGroup();

    document.getElementById("rv-leads-only").addEventListener("click", () => {
      saveForQuote({
        fields: {project_type:"lead_generation",selected_package:"unsure",page_count:"not_applicable",budget:"discuss",payment_option:"discuss",maintenance_plan:"none"},
        addons: [],
        package: [interestNote]
      });
      location.href = "quote.html";
    });

    document.getElementById("rv-request").addEventListener("click", () => {
      const {total,monthly,chosen} = calculate();
      const message = document.getElementById("rv-message");

      message.hidden = total !== 0;
      if (total === 0) return;

      const campaign = chosen.find(e => e.name === "rv-social");
      const type = selected.dataset.package;
      const website = ["starter","business","growth","custom"].includes(type);
      const chosenNames = chosen.map(e => e.dataset.extra);
      const pages = website ? {starter:"2-3",business:"6-10",growth:"10+"}[type] : "not_applicable";

      saveForQuote({
        fields: {
          selected_package: website ? type : "unsure",
          project_type: website ? "new" : type,
          page_count: pages || "",
          maintenance_plan: ({0:"none",39:"care_starter",79:"care_growth",149:"care_pro"})[monthly]
        },
        addons: chosenNames,
        summary: "Your package: " + selected.querySelector("span").textContent + (chosen.length ? " + " + chosen.length + (chosen.length === 1 ? " extra" : " extras") : "") +
          ", estimated " + money(total) + (monthly ? " + " + money(monthly) + "/month" : "") + ".",
        package: [
          "Selection v1: " + JSON.stringify({tier:type,addons:chosenNames}),
          "Solution: " + type,
          ...(leadInterest.checked ? [interestNote] : []),
          "Extras: " + (chosenNames.join(", ") || "None"),
          ...(campaign ? ["Social campaign: " + campaign.parentElement.textContent.trim().replace(/\s+/g," ")] : []),
          "Estimated project: " + money(total),
          "Monthly support: " + money(monthly),
          "Subject to final scope and approval."
        ]
      });
      location.href = "quote.html";
    });

    // Homepage package buttons arrive with ?package=business.
    const wanted = new URLSearchParams(location.search).get("package");
    selectPackage(packages.find(p => p.dataset.package === wanted) || selected);
  }
});

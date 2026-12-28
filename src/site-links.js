// The homepage used to hold everything. Old links, adverts and QR codes (such as /#pricing)
// now open the page that has that section, keeping any utm tags.
(function () {
  var moved = {
    'quote': 'quote.html',
    'pricing': 'websites.html#pricing',
    'care-plans': 'websites.html#care-plans',
    'social-media': 'websites.html#social-media',
    'addons': 'websites.html#addons',
    'services': 'websites.html',
    'faq': 'websites.html#faq',
    'leads': 'leads.html',
    'lead-generation': 'leads.html',
    'rev-software': 'automation.html',
    'digital-solutions': 'automation.html#done-for-you',
    'premium-packages': 'automation.html#done-for-you'
  };
  function go() {
    var target = moved[window.location.hash.slice(1)];
    if (!target) return;
    var parts = target.split('#');
    window.location.replace(parts[0] + window.location.search + (parts[1] ? '#' + parts[1] : ''));
  }
  go();
  window.addEventListener('hashchange', go);
})();

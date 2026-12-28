/** The five everyday destinations, then the pages reached from Business. Module permissions decide which are visible. */
export const workspaceNavigationItems = [
  { label: 'Home', id: 'home', hash: '', symbol: 'grid' },
  { label: 'Growth', id: 'growth', hash: '#growth', symbol: 'growth' },
  { label: 'Customers', id: 'customers', hash: '#customers', symbol: 'people' },
  { label: 'Calendar', id: 'scheduling', hash: '#scheduling', symbol: 'calendar' },
  { label: 'Business', id: 'business', hash: '#business', symbol: 'business' },
  { label: 'Outcomes', id: 'programme', hash: '#programme', symbol: 'target' },
  { label: 'REV', id: 'rev', hash: '#rev', symbol: 'spark' },
] as const;

/** With Business, Outcomes opens from there. With Growth, REV does too, because Growth has the inbox and emails. */
export const underBusiness = (page: string, pages: string[]) =>
  pages.includes('business') && pages.includes(page) && (page === 'programme' || (page === 'rev' && pages.includes('growth')));

/** The five everyday destinations, then the pages reached from Business. Module permissions decide which are visible. */
export const workspaceNavigationItems = [
  { label: 'Home', id: 'home', hash: '', symbol: 'grid' },
  { label: 'Growth', id: 'growth', hash: '#growth', symbol: 'growth' },
  { label: 'Customers', id: 'customers', hash: '#customers', symbol: 'people' },
  { label: 'Scheduling', id: 'scheduling', hash: '#scheduling', symbol: 'calendar' },
  { label: 'Business', id: 'business', hash: '#business', symbol: 'business' },
  { label: 'Outcomes', id: 'programme', hash: '#programme', symbol: 'target' },
  { label: 'Bookings', id: 'rev', hash: '#rev', symbol: 'spark' },
] as const;

/** With Business and Growth, REV opens from Business, because Growth has the inbox and emails. */
export const underBusiness = (page: string, pages: string[]) =>
  page === 'rev' && ['rev', 'business', 'growth'].every(p => pages.includes(p));

/** Outcomes is for employment support providers, so an account with Growth and Business doesn't list it. Its records and #programme link still work. */
export const listedPages = (pages: string[]) =>
  pages.filter(p => !underBusiness(p, pages) && !(p === 'programme' && pages.includes('business') && pages.includes('growth')));

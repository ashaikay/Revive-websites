/** What each section does, for an owner whose plan doesn't include it. Prices always come from the server. */
export interface Unlock { title: string; does: string; points: string[] }

export const UNLOCKS: Record<string, Unlock> = {
  growth: { title: 'Growth', does: 'Finds businesses you could sell to.',
    points: ['Search by trade and town', 'See the best matches first', 'Reply and follow up in one inbox'] },
  customers: { title: 'Customers', does: 'Keeps every lead and customer in one place.',
    points: ['See who to call today', 'Move each lead from new to won', 'Keep notes on every customer'] },
  scheduling: { title: 'Scheduling', does: 'Plans your team’s work and time off.',
    points: ['Build a weekly rota', 'Staff ask for leave and you approve it', 'Allowances and bank holidays are counted for you'] },
  rev: { title: 'Bookings', does: 'Books meetings around your Outlook calendar.',
    points: ['Finds times when you’re free', 'You approve each meeting before it’s booked', 'Reminders you approve before they’re sent'] },
};

/**
 * Pages to show as locked. Only an owner or admin sees them: their missing sections are ones the
 * plan doesn't include, while a staff member's may simply be switched off by their manager.
 * Outcomes is a separate product, so its accounts aren't offered these.
 */
export const lockedPages = (pages: string[], managed: boolean) =>
  managed && pages.length > 0 && !pages.includes('programme') ? Object.keys(UNLOCKS).filter(p => !pages.includes(p)) : [];

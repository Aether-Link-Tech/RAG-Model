// Greeting on the new chat page. It changes with the time of day.

type PartOfDay = 'morning' | 'afternoon' | 'evening' | 'night';

// Each line works with a name after it: "Good morning, Sara" or "Up late, Sara?".
const GREETINGS: Record<PartOfDay, string[]> = {
  morning: ['Good morning', 'Morning', 'Ready to start, {name}?', 'Nice to see you'],
  afternoon: ['Good afternoon', 'Nice to see you', 'What are we reading today, {name}?', 'Welcome back'],
  evening: ['Good evening', 'Evening', 'Still curious, {name}?', 'Welcome back'],
  night: ['Up late, {name}?', 'Hello again', 'Late night reading, {name}?', 'Working late, {name}?'],
};

export function partOfDay(date: Date): PartOfDay {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 22) return 'evening';
  return 'night';
}

/** The person's name, or a name made from the email ("sara.khan92@..." -> "Sara Khan"). */
export function displayNameOf(user: { full_name?: string | null; email?: string | null } | null | undefined): string {
  const fullName = user?.full_name?.trim();
  if (fullName) return fullName;
  return (user?.email ?? '')
    .split('@')[0]
    .split(/[._\-+\d]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');
}

/** `pick` is a number from 0 up to 1 that chooses one of the lines for this time of day. */
export function greetingFor(name: string, date: Date, pick: number): string {
  const lines = GREETINGS[partOfDay(date)];
  const line = lines[Math.min(lines.length - 1, Math.floor(pick * lines.length))];
  if (line.includes('{name}')) return name ? line.replace('{name}', name) : line.replace(', {name}', '');
  return name ? `${line}, ${name}` : line;
}

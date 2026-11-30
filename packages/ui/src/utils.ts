import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// Match the custom font-size names registered in tokens.css. Otherwise the
// merger treats text-control/text-micro as colors and removes text-inverse.
const twMerge = extendTailwindMerge({ extend: { theme: { text: ['control', 'micro'] } } });

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

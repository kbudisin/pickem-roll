const ESPN_CDN = 'https://a.espncdn.com/i';

export function playerHeadshotUrl(id: string): string {
  return `${ESPN_CDN}/headshots/nba/players/full/${id}.png`;
}

export function teamLogoUrl(abbr: string): string {
  return `${ESPN_CDN}/teamlogos/nba/500/${abbr.toLowerCase()}.png`;
}

export function getInitials(name: string): string {
  return name.split(/[\s-]+/).map(n => n[0]).join('').substring(0, 3).toUpperCase();
}

export function lastName(name: string): string {
  const parts = name.split(' ');
  return parts.length > 1 ? parts[parts.length - 1] : name;
}

export function slotLeft(x: number): string { return `${(x / 300) * 100}%`; }
export function slotTop(y: number): string  { return `${(y / 230) * 100}%`; }

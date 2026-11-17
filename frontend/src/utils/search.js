export function normalizeSearchTerm(value) {
  return value.trim().toLowerCase();
}

export function normalizeLocalizedSearchTerm(value) {
  return value.trim().toLocaleLowerCase();
}

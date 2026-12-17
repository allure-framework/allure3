const TIME_PART_TYPES = new Set<Intl.DateTimeFormatPartTypes>([
  "dayPeriod",
  "hour",
  "minute",
  "second",
  "fractionalSecond",
]);

export const ensureAtSeparator = (formatted: string, atWord: string, parts?: Intl.DateTimeFormatPart[]): string => {
  const atSeparator = ` ${atWord} `;

  if (formatted.includes(atSeparator)) {
    return formatted;
  }

  if (parts) {
    const firstTimePartIndex = parts.findIndex((part) => TIME_PART_TYPES.has(part.type));
    const separatorIndex = firstTimePartIndex - 1;
    const separator = separatorIndex >= 0 ? parts[separatorIndex] : undefined;

    if (separator?.type !== "literal" || !separator.value.includes(",")) {
      return formatted;
    }

    const separatorStart = parts.slice(0, separatorIndex).reduce((length, part) => length + part.value.length, 0);

    if (formatted.slice(separatorStart, separatorStart + separator.value.length) !== separator.value) {
      return formatted;
    }

    return (
      formatted.slice(0, separatorStart) +
      separator.value.replace(",", ` ${atWord}`) +
      formatted.slice(separatorStart + separator.value.length)
    );
  }

  return formatted.replace(",", ` ${atWord}`);
};

/** Короткая форма адреса: имя чата, у которого нет ника. */
export const shortAddress = (address: string): string =>
  `${address.slice(0, 6)}…${address.slice(-4)}`;

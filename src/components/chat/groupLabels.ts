/** "1 участник", "3 участника", "12 участников" (правила русского множественного числа). */
export const membersLabel = (count: number): string => {
  const mod10 = count % 10;
  const mod100 = count % 100;
  const word =
    mod10 === 1 && mod100 !== 11
      ? 'участник'
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
      ? 'участника'
      : 'участников';
  return `${count} ${word}`;
};

/** Участники группового чата вместе с вами (в participants только остальные). */
export const groupSize = (participants: string[] | undefined): number =>
  (participants?.length ?? 0) + 1;

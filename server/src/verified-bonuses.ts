import { prepared } from "./db.ts";

// Reported awards that UFCStats omits even on a fresh read. The winner,
// opponent, date and bout ID must still agree. A finish or a payout alone
// does not establish a Performance of the Night award.
const awards: [date: string, fight: string, winner: string, opponent: string, kind: "perf" | "fotn"][] = [
  // https://www.mmafighting.com/ufc/402800/ufc-paris-bonuses-benoit-saint-denis-leads-list-on-action-packed-night
  ["2025-09-06", "d14fea43712707f0", "Benoit Saint Denis", "Mauricio Ruffy", "perf"],
  ["2025-09-06", "69b31593175f77ec", "Mason Jones", "Bolaji Oki", "perf"],
  ["2025-09-06", "23dbe713c4294c66", "Ante Delija", "Marcin Tybura", "perf"],
  ["2025-09-06", "5cd2dd6075fadcce", "Kaue Fernandes", "Harry Hardwick", "perf"],
  // https://www.sherdog.com/news/news/UFC-320-Bonuses-Jiri-Prochazka-Takes-Home-36100K-for-Comeback-Victory-198592
  ["2025-10-04", "2560ea97b2cce4ef", "Jiri Prochazka", "Khalil Rountree Jr.", "fotn"],
  // https://www.mmafighting.com/2024/8/25/24228414/dana-white-awards-wang-cong-with-50000-bonus-after-amazing-knockout-at-ufc-vegas-96
  ["2024-08-24", "d4127baf74b0e791", "Wang Cong", "Victoria Leonardo", "perf"],
  // https://www.mmafighting.com/2023/5/13/23722723/ufc-charlotte-bonuses-dana-white-hands-out-5-bonuses-including-bryan-battle-for-14-second-knockout
  ["2023-05-13", "81fda78adcaedbc7", "Bryan Battle", "Gabe Green", "perf"],
];

export function applyVerifiedBonuses(eventDate?: string): void {
  for (const [date, id, winner, opponent, kind] of awards) {
    if (eventDate && date !== eventDate) continue;
    prepared(`UPDATE fights SET ${kind}_bonus = 1
      WHERE id = ? AND COALESCE(${kind}_bonus, 0) = 0
        AND event_id IN (SELECT id FROM events WHERE date = ? AND complete = 1)
        AND ((f1_name = ? AND f1_outcome = 'win' AND f2_name = ? AND f2_outcome = 'loss')
          OR (f2_name = ? AND f2_outcome = 'win' AND f1_name = ? AND f1_outcome = 'loss'))`)
      .run(id, date, winner, opponent, winner, opponent);
  }
}

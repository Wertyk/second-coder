import { expect, it } from "vitest";
import { fingerprintCloudText, matchesCloudText } from "../../src/domain/privacy/cloudText";

it("requires both span thresholds and counts normalized Unicode characters", () => {
  const quoted = "Extraordinarily Complicated Documentation Assignments Every Tuesday";
  const briefSpan = "one two red blue cat dog fox hen";
  const long = `Earlier, ${briefSpan} appeared in the weekly report.`;
  const short = "😀".repeat(22) + "ok";
  const index = fingerprintCloudText([
    `${quoted} rarely goes well.`, "An unmistakably long singlewordhere accepted.", long, short,
  ]);
  const matches = (text: string) => matchesCloudText([text], [index]);
  expect(matches(`Yesterday, ${quoted} proved popular.`)).toBe(false);
  expect(matches(`${quoted} rarely goes well.`)).toBe(true);
  expect(matches("An unmistakably long singlewordhere was published.")).toBe(false);
  expect(matches("The quote was: An unmistakably long singlewordhere accepted.")).toBe(true);
  expect(matches(`They wrote “${long.slice(3, 51)}”.`)).toBe(true);
  expect(matches(`In this record, ${short} was mentioned.`)).toBe(true);
  const veryShort = "😀".repeat(21) + "ok";
  const justShort = fingerprintCloudText([veryShort]);
  expect(matchesCloudText([`Quote: ${veryShort}`], [justShort])).toBe(false);
  expect(matchesCloudText([veryShort], [justShort])).toBe(true);
});

import assert from "node:assert/strict";
import test from "node:test";
import { posterSides } from "../src/eventPoster.ts";

const first = { name: "Mia Pérez" };
const second = { name: "Jo Smith" };
const replacement = { name: "Ava Jones" };

test("a rematch follows the billed order across accents and a reshuffled card", () => {
  const card = [{ f1: replacement, f2: { name: "Sam Lee" } }, { f1: second, f2: first }];
  assert.deepEqual(posterSides(["Perez", "Smith 2"], card), [first, second]);
});

test("do not illustrate an outdated or ambiguous billing", () => {
  const names = ["Perez", "Smith"];
  assert.equal(posterSides(names, [{ f1: first, f2: replacement }, { f1: second, f2: { name: "Sam Lee" } }]), null);
  assert.equal(posterSides(names, [{ f1: first, f2: second }, { f1: { name: "Sam Smith" }, f2: { name: "Jo Perez" } }]), null);
});

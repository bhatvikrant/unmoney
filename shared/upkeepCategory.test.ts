import { expect, test } from "vitest";
import { pickUpkeepCategory, styled, upkeepInput, validateUpkeepAnswer, type Cat } from "./upkeepCategory";

let n = 0;
const cat = (name: string, parentId?: string, more: Partial<Cat> = {}): Cat => ({ _id: `c${++n}`, type: "expense", name, parentId, order: n, ...more });

test("a category of theirs that is a vehicle's upkeep is used as it is", () => {
  const transport = cat("Transport"), fuel = cat("Fuel", transport._id), service = cat("Bike service", transport._id);
  expect(pickUpkeepCategory([transport, fuel, service], { categoryId: transport._id, subcategoryId: fuel._id })).toEqual({ categoryId: transport._id, subcategoryId: service._id });
  // "Repairs" under the parent fuel sits in counts, though neither name says vehicle
  const daily = cat("Daily"), petrol = cat("Petrol", daily._id), repairs = cat("Repairs", daily._id);
  expect(pickUpkeepCategory([daily, petrol, repairs], { categoryId: daily._id, subcategoryId: petrol._id })).toEqual({ categoryId: daily._id, subcategoryId: repairs._id });
  const car = cat("Car maintenance");
  expect(pickUpkeepCategory([cat("Food"), car], { categoryId: "x" })).toEqual({ categoryId: car._id });
});

test("a repair that is not a vehicle's, an archived or a deleted category, or an income one is not taken", () => {
  const home = cat("Home"), repairs = cat("Repairs", home._id), food = cat("Food");
  const old = cat("Car service", undefined, { archivedAt: 1 }), gone = cat("Bike service", undefined, { deletedAt: 1 }), income = cat("Servicing", undefined, { type: "income" });
  expect(pickUpkeepCategory([home, repairs, food, old, gone, income], { categoryId: food._id })).toEqual({ create: { name: "Vehicle service" } });
});

test("none fits: a new one under where fuel goes, or a vehicle's category, named the way its neighbours are", () => {
  const transport = cat("Transport"), fuel = cat("Fuel", transport._id), cab = cat("Cab rides", transport._id);
  expect(pickUpkeepCategory([transport, fuel, cab], { categoryId: transport._id, subcategoryId: fuel._id })).toEqual({ create: { name: "Vehicle service", parentId: transport._id } });
  const bike = cat("🏍️ Bike"), food = cat("🍔 Food");
  expect(pickUpkeepCategory([food, bike], { categoryId: food._id })).toEqual({ create: { name: "🔧 Service", parentId: bike._id } });
  // UnMoney's own starting categories: "Social Life" says every word takes a capital
  const tops = ["Food", "Social Life", "Pets", "Transport"].map((name) => cat(name));
  expect(pickUpkeepCategory(tops, { categoryId: tops[0]._id })).toEqual({ create: { name: "Vehicle Service", parentId: tops[3]._id } });
});

test("a new name takes the neighbours' casing and emoji", () => {
  expect(styled("Vehicle service", ["groceries", "eating out"])).toBe("vehicle service");
  expect(styled("Vehicle service", ["Eating Out", "Rent"])).toBe("Vehicle Service");
  expect(styled("Vehicle service", ["Eating out", "Rent"])).toBe("Vehicle service");
  expect(styled("Vehicle service", ["🍔 Food", "🏠 Rent", "Gifts"])).toBe("🔧 Vehicle service");
  expect(styled("Vehicle service", [])).toBe("Vehicle service");
});

test("Claude's pick holds only when it points at the user's own categories", () => {
  const transport = cat("Transport"), fuel = cat("Fuel", transport._id), food = cat("Food"), gone = cat("Car", undefined, { deletedAt: 1 });
  const cats = [transport, fuel, food, gone];
  const { input, ids } = upkeepInput(cats, { categoryId: transport._id, subcategoryId: fuel._id });
  // numbers, not ids, and nothing deleted
  expect(input).toEqual({ categories: [{ n: 1, name: "Transport", parent: null }, { n: 2, name: "Fuel", parent: 1 }, { n: 3, name: "Food", parent: null }], fuel: 2 });
  expect(validateUpkeepAnswer({ use: 1, create: null }, cats, ids)).toEqual({ categoryId: transport._id });
  expect(validateUpkeepAnswer({ use: 2, create: null }, cats, ids)).toEqual({ categoryId: transport._id, subcategoryId: fuel._id });
  expect(validateUpkeepAnswer({ use: null, create: { name: " Bike  service ", parent: 1 } }, cats, ids)).toEqual({ create: { name: "Bike service", parentId: transport._id } });
  expect(validateUpkeepAnswer({ use: null, create: { name: "Vehicle", parent: null } }, cats, ids)).toEqual({ create: { name: "Vehicle" } });
  // a name already there under that parent is that category
  expect(validateUpkeepAnswer({ use: null, create: { name: "fuel", parent: 1 } }, cats, ids)).toEqual({ categoryId: transport._id, subcategoryId: fuel._id });
  // a number not on the list, a subcategory as parent, no name, a name too long, nothing at all
  for (const bad of [{ use: 9, create: null }, { use: null, create: { name: "Service", parent: 2 } }, { use: null, create: { name: "Service", parent: 7 } }, { use: null, create: { name: " ", parent: 1 } }, { use: null, create: { name: "x".repeat(31), parent: 1 } }, { use: null, create: null }, null, "use 1"]) {
    expect(validateUpkeepAnswer(bad, cats, ids)).toBeNull();
  }
});

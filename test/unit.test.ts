import { describe, expect, test } from "bun:test";
import { matches, patternError, topicError } from "../src/topics";

describe("topics", () => {
  test("names", () => {
    expect(topicError("orders.trip.dispatched")).toBeNull();
    expect(topicError("hrms")).toBeNull();
    expect(topicError("Orders.trip")).not.toBeNull();
    expect(topicError("orders..trip")).not.toBeNull();
    expect(topicError("orders.*")).not.toBeNull();
    expect(topicError("")).not.toBeNull();
    expect(patternError("orders.*.done")).toBeNull();
    expect(patternError("#")).toBeNull();
    expect(patternError("orders.tr*")).not.toBeNull();
  });

  test("matching", () => {
    expect(matches("orders.trip.dispatched", "orders.trip.dispatched")).toBe(true);
    expect(matches("orders.trip.*", "orders.trip.dispatched")).toBe(true);
    expect(matches("orders.trip.*", "orders.trip")).toBe(false);
    expect(matches("orders.trip.*", "orders.trip.leg.done")).toBe(false);
    expect(matches("orders.#", "orders")).toBe(true);
    expect(matches("orders.#", "orders.trip.leg.done")).toBe(true);
    expect(matches("orders.#", "hrms.punch")).toBe(false);
    expect(matches("#", "anything.at.all")).toBe(true);
    expect(matches("*.punched_in", "hrms.punched_in")).toBe(true);
    expect(matches("#.done", "orders.trip.done")).toBe(true);
    expect(matches("#.done", "done")).toBe(true);
    expect(matches("orders.*.#", "orders")).toBe(false);
  });
});

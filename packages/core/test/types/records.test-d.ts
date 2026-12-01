import { describe, expectTypeOf, it } from "vitest";
import type { RecordType } from "../../src/enums.js";
import { setRecordValueMilli, type RecordSet } from "../../src/records.js";

/**
 * Refactor PR 2b — `setRecordValueMilli` names a rule for every record type: its `switch` ends in a `never`
 * assignment, so a type added to `RECORD_TYPE_VALUES` without a case fails to compile there. This pins the input it
 * is checked against: exactly `RecordType`, nothing wider.
 */
describe("setRecordValueMilli's record types", () => {
  it("takes exactly RecordType", () => {
    expectTypeOf(setRecordValueMilli).parameter(0).toEqualTypeOf<RecordType>();
    expectTypeOf(setRecordValueMilli).parameter(1).toEqualTypeOf<RecordSet>();
    expectTypeOf(setRecordValueMilli).returns.toEqualTypeOf<number | null>();
  });

  it("refuses a name that is not a record type", () => {
    const s = {} as RecordSet;
    // @ts-expect-error "max_pace" is not a RecordType
    setRecordValueMilli("max_pace", s);
  });
});

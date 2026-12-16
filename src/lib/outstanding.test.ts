import { expect, test } from "vitest";
import type { Invoice, DealFlow } from "./api";
import { buyerBalances, quickUpdate } from "./outstanding";

const inv = {id:"i",status:"paid",total:4860,due_date:"2026-12-18"} as Invoice;
const flow = {id:"a",invoice_id:"i",payment_received_amount:4860,deposit_amount:1000} as DealFlow;
const link = {deal_flow_id:"a",buyer_paired:1000};
test("a partial link supersedes a recorded full payment and deposit", () => {
  expect(buyerBalances([inv],[flow],[link])).toEqual({total:3860,bills:[{invoice:inv,paid:1000,due:3860}]});
});
test("unlinked receipts overlap deposits and an unlinked invoice stays due", () => {
  expect(buyerBalances([inv],[{...flow,payment_received_amount:1250}],[]).total).toBe(3610);
  expect(buyerBalances([inv],[{...flow,payment_received_amount:0}],[]).total).toBe(3860);
  expect(buyerBalances([{...inv,status:"sent"}],[],[]).total).toBe(4860);
});
test("no drafts, archives, voids, completed deals or overpayment offsets", () => {
  const skipped = [{status:"draft"},{archived:true},{voided:true},{is_complete:true}].map(x=>({...inv,...x}));
  expect(buyerBalances([...skipped,{...inv,id:"b",status:"sent",total:1.23}],[flow],[link]).total).toBe(1.23);
  expect(buyerBalances([inv],[{...flow,stage:"complete"}],[link]).bills).toHaveLength(0);
  expect(buyerBalances([inv],[flow],[{...link,buyer_paired:4900}]).total).toBe(0);
});
test("editing a note preserves the stored line amount, tax fraction and return policy", () => {
  const form = new FormData();
  for (const [key,val] of Object.entries({due:inv.due_date,desc0:"Cases",qty0:"2",rate0:"5",notes:""})) form.set(key,val);
  const update = () => quickUpdate({...inv,subtotal:9,tax:.72},[{description:"Cases",qty:2,rate:5,amount:9}],form);
  expect(update()).toMatchObject({tax_rate:.08,notes:"",line_items:[{amount:9}]});
  expect(update()).not.toHaveProperty("return_policy");
  form.set("qty0","3");
  expect(update().line_items[0].amount).toBe(15);
  form.set("qty0","0");
  expect(update).toThrow();
});

test("a paid marker settles the invoice only when no amount was recorded", () => {
  const empty = {...flow, payment_received_amount:0, deposit_amount:0};
  expect(buyerBalances([inv],[],[])).toEqual({bills:[],total:0});
  expect(buyerBalances([inv],[empty],[{...link,buyer_paired:0}]).bills).toHaveLength(0);
  expect(buyerBalances([inv],[empty],[link]).total).toBe(3860);
  expect(buyerBalances([{...inv,status:"sent"}],[empty],[]).total).toBe(4860);
});

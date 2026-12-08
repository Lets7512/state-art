export async function placeOrder(req: Request) {
  const user = await db.findUser(req.userId);
  const charge = await payments.charge(req.amount, user.id);
  if (!charge.ok) return { ok: false, error: "payment_declined" };
  const order = await db.insertOrder(user.id, req.items, charge.id);
  return { ok: true, orderId: order.id };
}

"""Checkout pricing & order state machine (e-commerce example).

Cart -> Promotion stacking -> Tax -> Inventory reservation -> Payment
authorization -> Fraud gate -> Order capture. Demonstrates a decision-heavy
algorithm with explicit Yes/No branches and a statechart for order lifecycle.
"""

from dataclasses import dataclass, field
from enum import Enum
from typing import Optional


class OrderState(Enum):
    CART = "cart"
    PRICED = "priced"
    RESERVED = "reserved"
    AUTHORIZED = "authorized"
    REVIEW = "review"
    CAPTURED = "captured"
    CANCELLED = "cancelled"
    REFUNDED = "refunded"


@dataclass
class CartLine:
    sku: str
    qty: int
    unit_cents: int


@dataclass
class Coupon:
    code: str
    percent_off: int = 0
    amount_off_cents: int = 0
    stackable: bool = True
    min_subtotal_cents: int = 0


@dataclass
class Checkout:
    order_id: str
    lines: list[CartLine] = field(default_factory=list)
    coupons: list[Coupon] = field(default_factory=list)
    loyalty_tier: str = "none"
    state: OrderState = OrderState.CART
    subtotal_cents: int = 0
    discount_cents: int = 0
    tax_cents: int = 0
    total_cents: int = 0
    risk_score: float = 0.0

    def subtotal(self) -> int:
        self.subtotal_cents = sum(l.qty * l.unit_cents for l in self.lines)
        return self.subtotal_cents

    def apply_promotions(self) -> int:
        """Stack eligible coupons; best single non-stackable wins."""
        base = self.subtotal()
        stackable = [c for c in self.coupons if c.stackable and base >= c.min_subtotal_cents]
        exclusive = [c for c in self.coupons if not c.stackable and base >= c.min_subtotal_cents]
        discount = 0
        for c in stackable:
            if c.percent_off:
                discount += base * c.percent_off // 100
            if c.amount_off_cents:
                discount += c.amount_off_cents
        best_exclusive = max(
            (base * c.percent_off // 100 + c.amount_off_cents for c in exclusive),
            default=0,
        )
        discount = max(discount + best_exclusive if exclusive else discount, best_exclusive if exclusive else 0)
        if self.loyalty_tier == "gold":
            discount += self.subtotal_cents * 5 // 100
        self.discount_cents = min(discount, base)
        return self.discount_cents

    def compute_tax(self, rate_bps: int, tax_exempt: bool) -> int:
        taxable = self.subtotal() - self.discount_cents
        self.tax_cents = 0 if tax_exempt else taxable * rate_bps // 10000
        self.total_cents = taxable + self.tax_cents
        return self.tax_cents

    def reserve_inventory(self, available: dict[str, int]) -> OrderState:
        for line in self.lines:
            if available.get(line.sku, 0) < line.qty:
                self.state = OrderState.CANCELLED
                return self.state
        self.state = OrderState.RESERVED
        return self.state

    def authorize_payment(self, approved: bool, risk_score: float, threshold: float = 0.72) -> OrderState:
        self.risk_score = risk_score
        if not approved:
            self.state = OrderState.CANCELLED
            return self.state
        if risk_score >= threshold:
            self.state = OrderState.REVIEW
            return self.state
        self.state = OrderState.AUTHORIZED
        return self.state

    def capture_or_cancel(self, cancel_requested: bool) -> OrderState:
        if cancel_requested and self.state in (OrderState.CART, OrderState.PRICED, OrderState.RESERVED, OrderState.AUTHORIZED):
            self.state = OrderState.CANCELLED
            return self.state
        if self.state == OrderState.AUTHORIZED:
            self.state = OrderState.CAPTURED
        return self.state

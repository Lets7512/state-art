"""Order fulfillment & retry state-machine service (Python example)."""

from dataclasses import dataclass, field
from enum import Enum
from typing import Optional


class OrderState(Enum):
    CREATED = "created"
    RESERVED = "reserved"
    AUTHORIZED = "authorized"
    CAPTURED = "captured"
    FAILED = "failed"
    CANCELLED = "cancelled"


@dataclass
class PaymentAttempt:
    attempt_no: int
    amount_cents: int
    approved: bool
    decline_code: str = ""


@dataclass
class OrderWorkflow:
    order_id: str
    state: OrderState = OrderState.CREATED
    retries: int = 0
    max_retries: int = 2
    attempts: list[PaymentAttempt] = field(default_factory=list)
    failure_reason: str = ""

    def reserve_inventory(self, in_stock: bool) -> OrderState:
        if self.state != OrderState.CREATED:
            raise ValueError(f"cannot reserve from {self.state.value}")
        if not in_stock:
            self.state = OrderState.FAILED
            self.failure_reason = "out_of_stock"
            return self.state
        self.state = OrderState.RESERVED
        return self.state

    def authorize_payment(self, amount_cents: int, card_valid: bool) -> OrderState:
        if self.state != OrderState.RESERVED:
            raise ValueError(f"cannot authorize from {self.state.value}")
        if amount_cents <= 0:
            self.state = OrderState.CANCELLED
            self.failure_reason = "non_positive_amount"
            return self.state
        attempt = PaymentAttempt(
            attempt_no=self.retries + 1,
            amount_cents=amount_cents,
            approved=card_valid,
            decline_code="" if card_valid else "card_declined",
        )
        self.attempts.append(attempt)
        if card_valid:
            self.state = OrderState.AUTHORIZED
            return self.state
        self.retries += 1
        if self.retries > self.max_retries:
            self.state = OrderState.FAILED
            self.failure_reason = "max_retries_exceeded"
        return self.state

    def capture_or_cancel(self, cancel_requested: bool) -> OrderState:
        if cancel_requested and self.state in (OrderState.CREATED, OrderState.RESERVED, OrderState.AUTHORIZED):
            self.state = OrderState.CANCELLED
            return self.state
        if self.state == OrderState.AUTHORIZED:
            self.state = OrderState.CAPTURED
        return self.state

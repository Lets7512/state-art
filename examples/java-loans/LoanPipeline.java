package com.stateart.loans;

public class LoanPipeline {
    public enum Decision {
        PENDING,
        UNDER_REVIEW,
        APPROVED,
        REJECTED
    }

    public record Application(String applicantId, int creditScore, long incomeCents, long requestedCents) {}

    public Decision evaluate(Application app, boolean kycVerified) {
        if (!kycVerified) {
            return Decision.REJECTED;
        }
        if (app.creditScore() < 580 || app.incomeCents() <= 0) {
            return Decision.REJECTED;
        }
        long maxEligible = app.incomeCents() * 4L;
        if (app.requestedCents() > maxEligible) {
            return Decision.UNDER_REVIEW;
        }
        return Decision.APPROVED;
    }

    public Decision escalateManualReview(Decision current, boolean underwriterSignoff) {
        if (current != Decision.UNDER_REVIEW) {
            return current;
        }
        return underwriterSignoff ? Decision.APPROVED : Decision.REJECTED;
    }
}

import Foundation

// Codex signed in with ChatGPT, Standard speed. USD per million tokens.
// https://help.openai.com/en/articles/20001415-chatgpt-rate-card-for-enterprise-usd-pricing
// This is a comparison rate, independent of plan entitlements and API-key tiers.
struct CodexRate: Codable {
    static let checked = "2026-12-25"
    let input: Decimal
    let cached: Decimal
    let output: Decimal

    private init(_ inputCents: Int, _ cachedCents: Int, _ outputCents: Int) {
        input = Decimal(inputCents) / 100
        cached = Decimal(cachedCents) / 100
        output = Decimal(outputCents) / 100
    }

    // Use exact IDs only. A new variant can have different pricing.
    static func lookup(_ model: String) -> CodexRate? {
        switch model.lowercased() {
        case "gpt-6.3-astra", "gpt-6.2-astra": return CodexRate(800, 40, 4000)
        case "gpt-6.2-sol", "gpt-6.2-sol-work", "gpt-6.1-sol": return CodexRate(200, 10, 1000)
        case "gpt-6.1-terra": return CodexRate(100, 5, 500)
        case "gpt-6-astra": return CodexRate(1000, 100, 5000)
        case "gpt-6-sol": return CodexRate(200, 20, 1000)
        case "gpt-6-luna": return CodexRate(10, 1, 50)
        case "gpt-5.6-sol": return CodexRate(500, 50, 3000)
        case "gpt-5.6-terra": return CodexRate(200, 20, 1200)
        case "gpt-5.6-luna": return CodexRate(20, 2, 120)
        default: return nil
        }
    }

    func estimate(_ u: Usage) -> Decimal {
        // Cached tokens are a subset of input, reasoning is a subset of output.
        // No extra charge for cache writes or long context on this rate card.
        let prompt = Decimal(u.fresh) * input + Decimal(u.cached) * cached
        return (prompt + Decimal(u.output) * output) / 1_000_000
    }
}

struct Cost: Codable {
    var usd: Decimal?
    var pricedTokens = 0
    var unpricedCalls = 0

    mutating func include(_ amount: Decimal?, tokens: Int) {
        guard let amount else {
            unpricedCalls += 1
            return
        }
        usd = (usd ?? 0) + amount
        pricedTokens += tokens
    }
}

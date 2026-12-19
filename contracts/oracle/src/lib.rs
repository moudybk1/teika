#![no_std]
// Signatures follow spec section 5.2: the constructor has 7 parameters plus env.
#![allow(clippy::too_many_arguments)]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN, Env, Vec,
};

const MAX_INPUTS: u32 = 64;
const INSTANCE_LIFETIME_THRESHOLD: u32 = 100_000;
const INSTANCE_BUMP_AMOUNT: u32 = 518_400;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = 100_000;
const PERSISTENT_BUMP_AMOUNT: u32 = 518_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum OracleError {
    NotReporter = 1,
    WrongPeriod = 2,
    AlreadyReported = 3,
    TooFewSources = 4,
    TooManyInputs = 5,
    MoveTooLarge = 6,
    NotAdmin = 7,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Fixing {
    pub median: i128,
    pub sources: u32,
    pub evidence: BytesN<32>,
    pub reported_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleConfig {
    pub admin: Address,
    pub reporter: Address,
    pub period_secs: u64,
    pub min_sources: u32,
    pub min_price: i128,
    pub max_price: i128,
    pub max_move_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Config,
    Latest,
    Fixing(u32),
}

#[contractevent(topics = ["report"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReportEvent {
    #[topic]
    pub period: u32,
    pub median: i128,
    pub sources: u32,
    pub evidence: BytesN<32>,
}

#[contractevent(topics = ["set_reporter"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReporterRotatedEvent {
    pub admin: Address,
    pub reporter: Address,
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
}

#[contract]
pub struct OracleContract;

#[contractimpl]
impl OracleContract {
    pub fn __constructor(
        env: Env,
        admin: Address,
        reporter: Address,
        period_secs: u64,
        min_sources: u32,
        min_price: i128,
        max_price: i128,
        max_move_bps: u32,
    ) {
        assert!(period_secs > 0, "period_secs must be positive");
        assert!(
            (1..=MAX_INPUTS).contains(&min_sources),
            "min_sources must be between 1 and 64"
        );
        assert!(min_price > 0, "min_price must be positive");
        assert!(max_price >= min_price, "max_price must be >= min_price");

        let config = OracleConfig {
            admin,
            reporter,
            period_secs,
            min_sources,
            min_price,
            max_price,
            max_move_bps,
        };
        env.storage().instance().set(&DataKey::Config, &config);
        extend_instance(&env);
    }

    pub fn report(
        env: Env,
        reporter: Address,
        period: u32,
        prices: Vec<i128>,
        evidence: BytesN<32>,
    ) -> Result<Fixing, OracleError> {
        reporter.require_auth();
        extend_instance(&env);

        let config: OracleConfig = env
            .storage()
            .instance()
            .get(&DataKey::Config)
            .expect("missing config");

        if reporter != config.reporter {
            return Err(OracleError::NotReporter);
        }

        let now = env.ledger().timestamp();
        let curr_period = u32::try_from(now / config.period_secs).expect("period overflow");
        if period != curr_period {
            return Err(OracleError::WrongPeriod);
        }

        let fixing_key = DataKey::Fixing(period);
        if env.storage().persistent().has(&fixing_key) {
            return Err(OracleError::AlreadyReported);
        }

        if prices.len() > MAX_INPUTS {
            return Err(OracleError::TooManyInputs);
        }

        let mut valid = [0i128; MAX_INPUTS as usize];
        let mut count: usize = 0;

        for price in prices.iter() {
            if price >= config.min_price && price <= config.max_price {
                valid[count] = price;
                count += 1;
            }
        }

        if (count as u32) < config.min_sources {
            return Err(OracleError::TooFewSources);
        }

        // Insertion sort on bounded slice [0..count]
        for i in 1..count {
            let key = valid[i];
            let mut j = i;
            while j > 0 && valid[j - 1] > key {
                valid[j] = valid[j - 1];
                j -= 1;
            }
            valid[j] = key;
        }

        let median = if count % 2 == 1 {
            valid[count / 2]
        } else {
            let lo = valid[count / 2 - 1];
            let hi = valid[count / 2];
            lo.checked_add(hi).expect("median sum overflow") / 2
        };

        if let Some(prev_period) = env
            .storage()
            .instance()
            .get::<DataKey, u32>(&DataKey::Latest)
        {
            let prev_key = DataKey::Fixing(prev_period);
            let prev: Fixing = env
                .storage()
                .persistent()
                .get(&prev_key)
                .expect("missing previous fixing");
            env.storage().persistent().extend_ttl(
                &prev_key,
                PERSISTENT_LIFETIME_THRESHOLD,
                PERSISTENT_BUMP_AMOUNT,
            );

            let diff = if median >= prev.median {
                median.checked_sub(prev.median).expect("diff overflow")
            } else {
                prev.median.checked_sub(median).expect("diff overflow")
            };

            let lhs = diff.checked_mul(10_000).expect("move lhs overflow");
            let rhs = prev
                .median
                .checked_mul(config.max_move_bps as i128)
                .expect("move rhs overflow");
            if lhs > rhs {
                return Err(OracleError::MoveTooLarge);
            }
        }

        let fixing = Fixing {
            median,
            sources: count as u32,
            evidence: evidence.clone(),
            reported_at: now,
        };

        env.storage().persistent().set(&fixing_key, &fixing);
        env.storage().persistent().extend_ttl(
            &fixing_key,
            PERSISTENT_LIFETIME_THRESHOLD,
            PERSISTENT_BUMP_AMOUNT,
        );
        env.storage().instance().set(&DataKey::Latest, &period);

        ReportEvent {
            period,
            median,
            sources: count as u32,
            evidence,
        }
        .publish(&env);

        Ok(fixing)
    }

    pub fn set_reporter(env: Env, admin: Address, reporter: Address) -> Result<(), OracleError> {
        admin.require_auth();
        extend_instance(&env);

        let mut config: OracleConfig = env
            .storage()
            .instance()
            .get(&DataKey::Config)
            .expect("missing config");

        if admin != config.admin {
            return Err(OracleError::NotAdmin);
        }

        config.reporter = reporter.clone();
        env.storage().instance().set(&DataKey::Config, &config);

        ReporterRotatedEvent { admin, reporter }.publish(&env);
        Ok(())
    }

    pub fn get(env: Env, period: u32) -> Option<Fixing> {
        extend_instance(&env);
        let key = DataKey::Fixing(period);
        let res = env.storage().persistent().get::<DataKey, Fixing>(&key);
        if res.is_some() {
            env.storage().persistent().extend_ttl(
                &key,
                PERSISTENT_LIFETIME_THRESHOLD,
                PERSISTENT_BUMP_AMOUNT,
            );
        }
        res
    }

    pub fn latest(env: Env) -> Option<(u32, Fixing)> {
        extend_instance(&env);
        let period = env
            .storage()
            .instance()
            .get::<DataKey, u32>(&DataKey::Latest)?;
        let key = DataKey::Fixing(period);
        let fixing = env.storage().persistent().get::<DataKey, Fixing>(&key)?;
        env.storage().persistent().extend_ttl(
            &key,
            PERSISTENT_LIFETIME_THRESHOLD,
            PERSISTENT_BUMP_AMOUNT,
        );
        Some((period, fixing))
    }

    pub fn current_period(env: Env) -> u32 {
        extend_instance(&env);
        let config: OracleConfig = env
            .storage()
            .instance()
            .get(&DataKey::Config)
            .expect("missing config");
        u32::try_from(env.ledger().timestamp() / config.period_secs).expect("period overflow")
    }

    pub fn config(env: Env) -> OracleConfig {
        extend_instance(&env);
        env.storage()
            .instance()
            .get(&DataKey::Config)
            .expect("missing config")
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        Env,
    };

    const DAY: u64 = 86_400;
    const MIN_PRICE: i128 = 5_000_000; // $0.50
    const MAX_PRICE: i128 = 200_000_000; // $20.00

    fn setup() -> (Env, OracleContractClient<'static>, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|li| {
            li.timestamp = 20_808 * DAY + 3600; // 2026-12-21
        });
        let admin = Address::generate(&env);
        let reporter = Address::generate(&env);
        let id = env.register(
            OracleContract,
            (&admin, &reporter, DAY, 8u32, MIN_PRICE, MAX_PRICE, 2500u32),
        );
        let client = OracleContractClient::new(&env, &id);
        (env, client, admin, reporter)
    }

    fn ev(env: &Env, byte: u8) -> BytesN<32> {
        BytesN::from_array(env, &[byte; 32])
    }

    fn vec8(env: &Env) -> Vec<i128> {
        Vec::from_array(
            env,
            [
                32_000_000, 35_000_000, 37_000_000, 38_000_000, 39_000_000, 41_000_000, 43_000_000,
                45_000_000,
            ],
        )
    }

    #[test]
    fn reporter_auth_and_error_cases() {
        let (env, client, _admin, reporter) = setup();
        let stranger = Address::generate(&env);
        let p = client.current_period();
        assert_eq!(p, 20_808);

        // Wrong reporter -> NotReporter
        let err = client
            .try_report(&stranger, &p, &vec8(&env), &ev(&env, 1))
            .unwrap_err()
            .unwrap();
        assert_eq!(err, OracleError::NotReporter);

        // Wrong period -> WrongPeriod
        let err = client
            .try_report(&reporter, &(p + 1), &vec8(&env), &ev(&env, 1))
            .unwrap_err()
            .unwrap();
        assert_eq!(err, OracleError::WrongPeriod);

        // 7 valid sources -> TooFewSources
        let seven = Vec::from_array(
            &env,
            [
                30_000_000, 31_000_000, 32_000_000, 33_000_000, 34_000_000, 35_000_000, 36_000_000,
            ],
        );
        let err = client
            .try_report(&reporter, &p, &seven, &ev(&env, 1))
            .unwrap_err()
            .unwrap();
        assert_eq!(err, OracleError::TooFewSources);

        // Out-of-bounds $0.40 and $25.00 ignored, leaving only 7 valid -> TooFewSources
        let with_outliers = Vec::from_array(
            &env,
            [
                4_000_000,   // $0.40 ignored
                250_000_000, // $25.00 ignored
                30_000_000,
                31_000_000,
                32_000_000,
                33_000_000,
                34_000_000,
                35_000_000,
                36_000_000,
            ],
        );
        let err = client
            .try_report(&reporter, &p, &with_outliers, &ev(&env, 1))
            .unwrap_err()
            .unwrap();
        assert_eq!(err, OracleError::TooFewSources);

        // > 64 inputs -> TooManyInputs
        let mut too_many = Vec::new(&env);
        for i in 0..65 {
            too_many.push_back(30_000_000 + (i as i128) * 100_000);
        }
        let err = client
            .try_report(&reporter, &p, &too_many, &ev(&env, 1))
            .unwrap_err()
            .unwrap();
        assert_eq!(err, OracleError::TooManyInputs);

        // 8 valid + 2 out-of-bounds succeeds and stores 8 sources
        let mut valid_with_outliers = vec8(&env);
        valid_with_outliers.push_back(4_000_000); // ignored
        valid_with_outliers.push_back(250_000_000); // ignored
        let fixing = client.report(&reporter, &p, &valid_with_outliers, &ev(&env, 7));
        // Middle two of vec8 are 38_000_000 and 39_000_000 -> mean = 38_500_000
        assert_eq!(fixing.median, 38_500_000);
        assert_eq!(fixing.sources, 8);
        assert_eq!(client.latest(), Some((p, fixing.clone())));

        // Second report same period -> AlreadyReported
        let err = client
            .try_report(&reporter, &p, &vec8(&env), &ev(&env, 2))
            .unwrap_err()
            .unwrap();
        assert_eq!(err, OracleError::AlreadyReported);
    }

    #[test]
    fn even_rounding_and_odd_median_and_move_guard() {
        let (env, client, admin, reporter) = setup();
        let p = client.current_period();

        // Even count with odd sum rounds down: (38_000_001 + 38_000_002) / 2 = 38_000_001
        let even_odd_sum = Vec::from_array(
            &env,
            [
                45_000_000, 31_000_000, 38_000_002, 41_000_000, 32_000_000, 38_000_001, 44_000_000,
                30_000_000,
            ],
        );
        let f1 = client.report(&reporter, &p, &even_odd_sum, &ev(&env, 1));
        assert_eq!(f1.median, 38_000_001);

        // Next day: 30% jump fails with MoveTooLarge (38_000_001 * 1.30 = 49_400_001)
        env.ledger().with_mut(|li| li.timestamp += DAY);
        let p2 = client.current_period();
        let jump_30 = Vec::from_array(&env, [49_500_000; 9]);
        let err = client
            .try_report(&reporter, &p2, &jump_30, &ev(&env, 2))
            .unwrap_err()
            .unwrap();
        assert_eq!(err, OracleError::MoveTooLarge);

        // Exact +25% (within max_move_bps = 2500) succeeds with odd 9 sources
        // 38_000_001 * 1.25 = 47_500_001.25 -> 47_500_001
        let jump_25 = Vec::from_array(
            &env,
            [
                40_000_000, 41_000_000, 42_000_000, 43_000_000, 47_500_001, 48_000_000, 49_000_000,
                50_000_000, 51_000_000,
            ],
        );
        let f2 = client.report(&reporter, &p2, &jump_25, &ev(&env, 3));
        assert_eq!(f2.median, 47_500_001);
        assert_eq!(f2.sources, 9);

        // Boundary prices $0.50 and $20.00 are accepted; rotate reporter
        let new_reporter = Address::generate(&env);
        let stranger = Address::generate(&env);
        let err = client
            .try_set_reporter(&stranger, &new_reporter)
            .unwrap_err()
            .unwrap();
        assert_eq!(err, OracleError::NotAdmin);

        client.set_reporter(&admin, &new_reporter);
        env.ledger().with_mut(|li| li.timestamp += DAY);
        let p3 = client.current_period();
        let boundary = Vec::from_array(
            &env,
            [
                MIN_PRICE, MAX_PRICE, 40_000_000, 41_000_000, 42_000_000, 43_000_000, 44_000_000,
                45_000_000,
            ],
        );
        let f3 = client.report(&new_reporter, &p3, &boundary, &ev(&env, 4));
        assert_eq!(f3.sources, 8);
        assert_eq!(f3.median, 42_500_000);
    }

    #[test]
    #[should_panic]
    fn report_requires_auth() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let reporter = Address::generate(&env);
        let id = env.register(
            OracleContract,
            (&admin, &reporter, DAY, 8u32, MIN_PRICE, MAX_PRICE, 2500u32),
        );
        let client = OracleContractClient::new(&env, &id);
        client.report(&reporter, &0, &vec8(&env), &ev(&env, 1));
    }

    #[test]
    #[should_panic]
    fn set_reporter_requires_auth() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let reporter = Address::generate(&env);
        let id = env.register(
            OracleContract,
            (&admin, &reporter, DAY, 8u32, MIN_PRICE, MAX_PRICE, 2500u32),
        );
        let client = OracleContractClient::new(&env, &id);
        client.set_reporter(&admin, &Address::generate(&env));
    }
}

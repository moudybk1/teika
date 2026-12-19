#![no_std]
// Signatures follow spec section 5.3: create_series has 7 parameters plus env.
#![allow(clippy::too_many_arguments)]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    token::Client as TokenClient, Address, BytesN, Env, Vec,
};

pub const SCALE: i128 = 10_000_000;
pub const MAX_BOARD_OFFERS: u32 = 50;
pub const MAX_SERIES_PERIODS: u32 = 14;
pub const GRACE_PERIODS: u32 = 3;
// Board-spam controls from the threat model (spec 7.3, 10.1).
pub const MIN_OFFER_AMOUNT: i128 = SCALE; // one coupon
pub const MAX_OFFERS_PER_ADDRESS: u32 = 5; // per series board

const INSTANCE_LIFETIME_THRESHOLD: u32 = 100_000;
const INSTANCE_BUMP_AMOUNT: u32 = 518_400;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = 100_000;
const PERSISTENT_BUMP_AMOUNT: u32 = 518_400;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleFixing {
    pub median: i128,
    pub sources: u32,
    pub evidence: BytesN<32>,
    pub reported_at: u64,
}

#[contractclient(name = "OracleClient")]
pub trait OracleInterface {
    fn get(env: Env, period: u32) -> Option<OracleFixing>;
    fn current_period(env: Env) -> u32;
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Side {
    Up = 0,
    Down = 1,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    Open = 0,
    Settled = 1,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Series {
    pub oracle: Address,
    pub floor: i128,
    pub cap: i128,
    pub first_period: u32,
    pub n_periods: u32,
    pub min_periods: u32,
    pub status: Status,
    pub pairs: i128,
    pub payout_up: i128,
    pub average: i128,
    pub periods_used: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Offer {
    pub series: u32,
    pub owner: Address,
    pub side: Side,
    pub price: i128,
    pub amount: i128,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum MarketError {
    NotAdmin = 1,
    BadSeries = 2,
    BadAmount = 3,
    Insufficient = 4,
    NotOpen = 5,
    NotReady = 6,
    AlreadySettled = 7,
    NotSettled = 8,
    BadOffer = 9,
    NotOwner = 10,
    PriceTooHigh = 11,
    BoardFull = 12,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    Token,
    SeriesCount,
    OfferCount,
    Series(u32),
    Bal(u32, Side, Address),
    Offer(u64),
    Board(u32),
}

#[contractevent(topics = ["series"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SeriesEvent {
    #[topic]
    pub id: u32,
    pub oracle: Address,
    pub floor: i128,
    pub cap: i128,
    pub first_period: u32,
    pub n_periods: u32,
}

#[contractevent(topics = ["mint"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MintEvent {
    #[topic]
    pub user: Address,
    #[topic]
    pub series: u32,
    pub amount: i128,
}

#[contractevent(topics = ["merge"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MergeEvent {
    #[topic]
    pub user: Address,
    #[topic]
    pub series: u32,
    pub amount: i128,
}

#[contractevent(topics = ["transfer"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TransferCouponEvent {
    #[topic]
    pub from: Address,
    #[topic]
    pub to: Address,
    pub series: u32,
    pub side: Side,
    pub amount: i128,
}

#[contractevent(topics = ["place"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlaceEvent {
    #[topic]
    pub offer_id: u64,
    #[topic]
    pub owner: Address,
    pub series: u32,
    pub side: Side,
    pub price: i128,
    pub amount: i128,
}

#[contractevent(topics = ["take"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TakeEvent {
    #[topic]
    pub offer_id: u64,
    #[topic]
    pub taker: Address,
    pub amount: i128,
    pub price: i128,
}

#[contractevent(topics = ["cancel"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CancelEvent {
    #[topic]
    pub offer_id: u64,
}

#[contractevent(topics = ["settle"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SettleEvent {
    #[topic]
    pub series: u32,
    pub average: i128,
    pub payout_up: i128,
    pub periods_used: u32,
}

#[contractevent(topics = ["redeem"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RedeemEvent {
    #[topic]
    pub user: Address,
    #[topic]
    pub series: u32,
    pub paid: i128,
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
}

fn extend_persistent(env: &Env, key: &DataKey) {
    env.storage().persistent().extend_ttl(
        key,
        PERSISTENT_LIFETIME_THRESHOLD,
        PERSISTENT_BUMP_AMOUNT,
    );
}

fn mul_div_up(a: i128, b: i128) -> i128 {
    let prod = a.checked_mul(b).expect("mul overflow");
    if prod == 0 {
        0
    } else {
        prod.checked_add(SCALE - 1).expect("round-up overflow") / SCALE
    }
}

fn mul_div_down(a: i128, b: i128) -> i128 {
    a.checked_mul(b).expect("mul overflow") / SCALE
}

fn read_series(env: &Env, id: u32) -> Result<Series, MarketError> {
    let key = DataKey::Series(id);
    let series = env
        .storage()
        .persistent()
        .get::<DataKey, Series>(&key)
        .ok_or(MarketError::BadSeries)?;
    extend_persistent(env, &key);
    Ok(series)
}

fn write_series(env: &Env, id: u32, series: &Series) {
    let key = DataKey::Series(id);
    env.storage().persistent().set(&key, series);
    extend_persistent(env, &key);
}

fn read_bal(env: &Env, series: u32, side: Side, user: &Address) -> i128 {
    let key = DataKey::Bal(series, side, user.clone());
    if let Some(bal) = env.storage().persistent().get::<DataKey, i128>(&key) {
        extend_persistent(env, &key);
        bal
    } else {
        0
    }
}

fn write_bal(env: &Env, series: u32, side: Side, user: &Address, amount: i128) {
    let key = DataKey::Bal(series, side, user.clone());
    env.storage().persistent().set(&key, &amount);
    extend_persistent(env, &key);
}

fn read_board(env: &Env, series: u32) -> Vec<u64> {
    let key = DataKey::Board(series);
    if let Some(board) = env.storage().persistent().get::<DataKey, Vec<u64>>(&key) {
        extend_persistent(env, &key);
        board
    } else {
        Vec::new(env)
    }
}

fn write_board(env: &Env, series: u32, board: &Vec<u64>) {
    let key = DataKey::Board(series);
    env.storage().persistent().set(&key, board);
    extend_persistent(env, &key);
}

fn remove_from_board(env: &Env, series: u32, offer_id: u64) {
    let board = read_board(env, series);
    let mut next = Vec::new(env);
    for id in board.iter() {
        if id != offer_id {
            next.push_back(id);
        }
    }
    write_board(env, series, &next);
}

fn token_client(env: &Env) -> TokenClient<'_> {
    let token: Address = env
        .storage()
        .instance()
        .get(&DataKey::Token)
        .expect("missing token");
    TokenClient::new(env, &token)
}

#[contract]
pub struct MarketContract;

#[contractimpl]
impl MarketContract {
    pub fn __constructor(env: Env, admin: Address, token: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::SeriesCount, &0u32);
        env.storage().instance().set(&DataKey::OfferCount, &0u64);
        extend_instance(&env);
    }

    pub fn create_series(
        env: Env,
        admin: Address,
        oracle: Address,
        floor: i128,
        cap: i128,
        first_period: u32,
        n_periods: u32,
        min_periods: u32,
    ) -> Result<u32, MarketError> {
        admin.require_auth();
        extend_instance(&env);

        let stored_admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("missing admin");
        if admin != stored_admin {
            return Err(MarketError::NotAdmin);
        }

        if floor < 0
            || cap <= floor
            || n_periods == 0
            || n_periods > MAX_SERIES_PERIODS
            || min_periods == 0
            || min_periods > n_periods
        {
            return Err(MarketError::BadSeries);
        }

        if first_period.checked_add(n_periods).is_none() {
            return Err(MarketError::BadSeries);
        }

        let id: u32 = env
            .storage()
            .instance()
            .get(&DataKey::SeriesCount)
            .unwrap_or(0);
        let next_id = id.checked_add(1).expect("series count overflow");
        env.storage()
            .instance()
            .set(&DataKey::SeriesCount, &next_id);

        let series = Series {
            oracle: oracle.clone(),
            floor,
            cap,
            first_period,
            n_periods,
            min_periods,
            status: Status::Open,
            pairs: 0,
            payout_up: 0,
            average: 0,
            periods_used: 0,
        };
        write_series(&env, id, &series);
        write_board(&env, id, &Vec::new(&env));

        SeriesEvent {
            id,
            oracle,
            floor,
            cap,
            first_period,
            n_periods,
        }
        .publish(&env);

        Ok(id)
    }

    pub fn mint(env: Env, user: Address, series: u32, amount: i128) -> Result<(), MarketError> {
        user.require_auth();
        extend_instance(&env);

        if amount <= 0 {
            return Err(MarketError::BadAmount);
        }

        let mut s = read_series(&env, series)?;
        if s.status != Status::Open {
            return Err(MarketError::NotOpen);
        }

        let width = s.cap.checked_sub(s.floor).expect("width underflow");
        let cost = mul_div_up(amount, width);

        s.pairs = s.pairs.checked_add(amount).expect("pairs overflow");
        write_series(&env, series, &s);

        let up = read_bal(&env, series, Side::Up, &user)
            .checked_add(amount)
            .expect("up balance overflow");
        let down = read_bal(&env, series, Side::Down, &user)
            .checked_add(amount)
            .expect("down balance overflow");
        write_bal(&env, series, Side::Up, &user, up);
        write_bal(&env, series, Side::Down, &user, down);

        if cost > 0 {
            token_client(&env).transfer(&user, env.current_contract_address(), &cost);
        }

        MintEvent {
            user,
            series,
            amount,
        }
        .publish(&env);

        Ok(())
    }

    pub fn merge(env: Env, user: Address, series: u32, amount: i128) -> Result<(), MarketError> {
        user.require_auth();
        extend_instance(&env);

        if amount <= 0 {
            return Err(MarketError::BadAmount);
        }

        let mut s = read_series(&env, series)?;
        let up = read_bal(&env, series, Side::Up, &user);
        let down = read_bal(&env, series, Side::Down, &user);
        if up < amount || down < amount {
            return Err(MarketError::Insufficient);
        }

        let width = s.cap.checked_sub(s.floor).expect("width underflow");
        let refund = mul_div_down(amount, width);

        write_bal(
            &env,
            series,
            Side::Up,
            &user,
            up.checked_sub(amount).expect("up underflow"),
        );
        write_bal(
            &env,
            series,
            Side::Down,
            &user,
            down.checked_sub(amount).expect("down underflow"),
        );
        s.pairs = s.pairs.checked_sub(amount).expect("pairs underflow");
        write_series(&env, series, &s);

        if refund > 0 {
            token_client(&env).transfer(&env.current_contract_address(), &user, &refund);
        }

        MergeEvent {
            user,
            series,
            amount,
        }
        .publish(&env);

        Ok(())
    }

    pub fn transfer(
        env: Env,
        from: Address,
        to: Address,
        series: u32,
        side: Side,
        amount: i128,
    ) -> Result<(), MarketError> {
        from.require_auth();
        extend_instance(&env);

        if amount <= 0 {
            return Err(MarketError::BadAmount);
        }

        let _s = read_series(&env, series)?;
        let from_bal = read_bal(&env, series, side, &from);
        if from_bal < amount {
            return Err(MarketError::Insufficient);
        }

        write_bal(
            &env,
            series,
            side,
            &from,
            from_bal.checked_sub(amount).expect("from underflow"),
        );
        let to_bal = read_bal(&env, series, side, &to)
            .checked_add(amount)
            .expect("to overflow");
        write_bal(&env, series, side, &to, to_bal);

        TransferCouponEvent {
            from,
            to,
            series,
            side,
            amount,
        }
        .publish(&env);

        Ok(())
    }

    pub fn place(
        env: Env,
        user: Address,
        series: u32,
        side: Side,
        price: i128,
        amount: i128,
    ) -> Result<u64, MarketError> {
        user.require_auth();
        extend_instance(&env);

        if amount < MIN_OFFER_AMOUNT || price <= 0 {
            return Err(MarketError::BadAmount);
        }

        let s = read_series(&env, series)?;
        if s.status != Status::Open {
            return Err(MarketError::NotOpen);
        }

        let mut board = read_board(&env, series);
        if board.len() >= MAX_BOARD_OFFERS {
            return Err(MarketError::BoardFull);
        }
        // ponytail: scans the board (at most 50 reads); keep a per-owner counter if the cap grows.
        let mut mine = 0u32;
        for id in board.iter() {
            let open: Option<Offer> = env.storage().persistent().get(&DataKey::Offer(id));
            if open.is_some_and(|o| o.owner == user) {
                mine += 1;
            }
        }
        if mine >= MAX_OFFERS_PER_ADDRESS {
            return Err(MarketError::BoardFull);
        }

        let bal = read_bal(&env, series, side, &user);
        if bal < amount {
            return Err(MarketError::Insufficient);
        }

        write_bal(
            &env,
            series,
            side,
            &user,
            bal.checked_sub(amount).expect("bal underflow"),
        );

        let offer_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::OfferCount)
            .unwrap_or(0);
        let next_offer_id = offer_id.checked_add(1).expect("offer count overflow");
        env.storage()
            .instance()
            .set(&DataKey::OfferCount, &next_offer_id);

        let offer = Offer {
            series,
            owner: user.clone(),
            side,
            price,
            amount,
        };
        let offer_key = DataKey::Offer(offer_id);
        env.storage().persistent().set(&offer_key, &offer);
        extend_persistent(&env, &offer_key);

        board.push_back(offer_id);
        write_board(&env, series, &board);

        PlaceEvent {
            offer_id,
            owner: user,
            series,
            side,
            price,
            amount,
        }
        .publish(&env);

        Ok(offer_id)
    }

    pub fn take(
        env: Env,
        user: Address,
        offer_id: u64,
        amount: i128,
        max_price: i128,
    ) -> Result<(), MarketError> {
        user.require_auth();
        extend_instance(&env);

        if amount <= 0 || max_price <= 0 {
            return Err(MarketError::BadAmount);
        }

        let offer_key = DataKey::Offer(offer_id);
        let mut offer = env
            .storage()
            .persistent()
            .get::<DataKey, Offer>(&offer_key)
            .ok_or(MarketError::BadOffer)?;
        if offer.amount <= 0 {
            return Err(MarketError::BadOffer);
        }

        let s = read_series(&env, offer.series)?;
        if s.status != Status::Open {
            return Err(MarketError::NotOpen);
        }

        if offer.price > max_price {
            return Err(MarketError::PriceTooHigh);
        }

        if offer.amount < amount {
            return Err(MarketError::Insufficient);
        }

        let cost = mul_div_up(amount, offer.price);

        offer.amount = offer.amount.checked_sub(amount).expect("offer underflow");
        if offer.amount == 0 {
            env.storage().persistent().remove(&offer_key);
            remove_from_board(&env, offer.series, offer_id);
        } else {
            env.storage().persistent().set(&offer_key, &offer);
            extend_persistent(&env, &offer_key);
        }

        let taker_bal = read_bal(&env, offer.series, offer.side, &user)
            .checked_add(amount)
            .expect("taker balance overflow");
        write_bal(&env, offer.series, offer.side, &user, taker_bal);

        if cost > 0 && user != offer.owner {
            token_client(&env).transfer(&user, &offer.owner, &cost);
        }

        TakeEvent {
            offer_id,
            taker: user,
            amount,
            price: offer.price,
        }
        .publish(&env);

        Ok(())
    }

    pub fn cancel(env: Env, user: Address, offer_id: u64) -> Result<(), MarketError> {
        user.require_auth();
        extend_instance(&env);

        let offer_key = DataKey::Offer(offer_id);
        let offer = env
            .storage()
            .persistent()
            .get::<DataKey, Offer>(&offer_key)
            .ok_or(MarketError::BadOffer)?;

        if offer.owner != user {
            return Err(MarketError::NotOwner);
        }

        env.storage().persistent().remove(&offer_key);
        remove_from_board(&env, offer.series, offer_id);

        let next_bal = read_bal(&env, offer.series, offer.side, &user)
            .checked_add(offer.amount)
            .expect("cancel balance overflow");
        write_bal(&env, offer.series, offer.side, &user, next_bal);

        CancelEvent { offer_id }.publish(&env);

        Ok(())
    }

    pub fn settle(env: Env, series: u32) -> Result<Series, MarketError> {
        extend_instance(&env);

        let mut s = read_series(&env, series)?;
        if s.status == Status::Settled {
            return Err(MarketError::AlreadySettled);
        }

        let oracle = OracleClient::new(&env, &s.oracle);
        let curr_period = oracle.current_period();
        let last_period = s
            .first_period
            .checked_add(s.n_periods - 1)
            .expect("last_period overflow");

        let mut sum: i128 = 0;
        let mut count: u32 = 0;
        let mut has_last = false;

        for offset in 0..s.n_periods {
            let p = s.first_period + offset;
            if let Some(fixing) = oracle.get(&p) {
                sum = sum.checked_add(fixing.median).expect("fixing sum overflow");
                count += 1;
                if p == last_period {
                    has_last = true;
                }
            }
        }

        let normal_ready = has_last && count >= s.min_periods;
        let fallback_ready = curr_period >= last_period.saturating_add(GRACE_PERIODS);
        if !normal_ready && !fallback_ready {
            return Err(MarketError::NotReady);
        }

        let width = s.cap.checked_sub(s.floor).expect("width underflow");
        if count == 0 {
            s.payout_up = width / 2;
            s.average = s.floor.checked_add(s.payout_up).expect("avg overflow");
            s.periods_used = 0;
        } else {
            let average = sum / (count as i128);
            let raw_up = average.checked_sub(s.floor).expect("payout underflow");
            s.payout_up = if raw_up < 0 {
                0
            } else if raw_up > width {
                width
            } else {
                raw_up
            };
            s.average = average;
            s.periods_used = count;
        }
        s.status = Status::Settled;
        write_series(&env, series, &s);

        SettleEvent {
            series,
            average: s.average,
            payout_up: s.payout_up,
            periods_used: s.periods_used,
        }
        .publish(&env);

        Ok(s)
    }

    pub fn redeem(env: Env, user: Address, series: u32) -> Result<i128, MarketError> {
        user.require_auth();
        extend_instance(&env);

        let s = read_series(&env, series)?;
        if s.status != Status::Settled {
            return Err(MarketError::NotSettled);
        }

        let up = read_bal(&env, series, Side::Up, &user);
        let down = read_bal(&env, series, Side::Down, &user);
        if up == 0 && down == 0 {
            return Err(MarketError::Insufficient);
        }

        let width = s.cap.checked_sub(s.floor).expect("width underflow");
        let payout_down = width
            .checked_sub(s.payout_up)
            .expect("payout_down underflow");

        let paid_up = mul_div_down(up, s.payout_up);
        let paid_down = mul_div_down(down, payout_down);
        let paid = paid_up.checked_add(paid_down).expect("paid overflow");

        write_bal(&env, series, Side::Up, &user, 0);
        write_bal(&env, series, Side::Down, &user, 0);

        if paid > 0 {
            token_client(&env).transfer(&env.current_contract_address(), &user, &paid);
        }

        RedeemEvent { user, series, paid }.publish(&env);

        Ok(paid)
    }

    pub fn series(env: Env, id: u32) -> Result<Series, MarketError> {
        extend_instance(&env);
        read_series(&env, id)
    }

    pub fn series_count(env: Env) -> u32 {
        extend_instance(&env);
        env.storage()
            .instance()
            .get(&DataKey::SeriesCount)
            .unwrap_or(0)
    }

    pub fn balance(env: Env, user: Address, series: u32, side: Side) -> i128 {
        extend_instance(&env);
        read_bal(&env, series, side, &user)
    }

    pub fn offer(env: Env, id: u64) -> Option<Offer> {
        extend_instance(&env);
        let key = DataKey::Offer(id);
        let res = env.storage().persistent().get::<DataKey, Offer>(&key);
        if res.is_some() {
            extend_persistent(&env, &key);
        }
        res
    }

    pub fn offers(env: Env, series: u32) -> Vec<u64> {
        extend_instance(&env);
        read_board(&env, series)
    }

    pub fn running_average(env: Env, series: u32) -> Result<(i128, u32), MarketError> {
        extend_instance(&env);
        let s = read_series(&env, series)?;
        let oracle = OracleClient::new(&env, &s.oracle);
        let mut sum: i128 = 0;
        let mut count: u32 = 0;
        for offset in 0..s.n_periods {
            let p = s.first_period + offset;
            if let Some(fixing) = oracle.get(&p) {
                sum = sum.checked_add(fixing.median).expect("sum overflow");
                count += 1;
            }
        }
        let avg = if count == 0 { 0 } else { sum / (count as i128) };
        Ok((avg, count))
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        contract, contractimpl,
        testutils::{Address as _, Ledger},
        token::Client as TokenClient,
        BytesN, Env,
    };

    const DAY: u64 = 86_400;
    const FLOOR: i128 = 33_000_000; // $3.30
    const CAP: i128 = 43_000_000; // $4.30

    // Minimal in-crate mock token + mock oracle for isolated, crystal-clear contract tests
    #[contract]
    pub struct MockOracle;

    #[contracttype]
    #[derive(Clone)]
    pub enum MockOracleKey {
        PeriodSecs,
        Fixing(u32),
    }

    #[contractimpl]
    impl MockOracle {
        pub fn __constructor(env: Env, period_secs: u64) {
            env.storage()
                .instance()
                .set(&MockOracleKey::PeriodSecs, &period_secs);
        }

        pub fn set_fixing(env: Env, period: u32, median: i128) {
            let fixing = OracleFixing {
                median,
                sources: 12,
                evidence: BytesN::from_array(&env, &[1u8; 32]),
                reported_at: env.ledger().timestamp(),
            };
            env.storage()
                .persistent()
                .set(&MockOracleKey::Fixing(period), &fixing);
        }

        pub fn get(env: Env, period: u32) -> Option<OracleFixing> {
            env.storage()
                .persistent()
                .get(&MockOracleKey::Fixing(period))
        }

        pub fn current_period(env: Env) -> u32 {
            let ps: u64 = env
                .storage()
                .instance()
                .get(&MockOracleKey::PeriodSecs)
                .unwrap();
            (env.ledger().timestamp() / ps) as u32
        }
    }

    struct EnvHarness<'a> {
        env: Env,
        admin: Address,
        oracle_id: Address,
        oracle: MockOracleClient<'a>,
        token: TokenClient<'a>,
        token_admin: soroban_sdk::token::StellarAssetClient<'a>,
        market_id: Address,
        market: MarketContractClient<'a>,
    }

    fn setup() -> EnvHarness<'static> {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|li| {
            li.timestamp = 20_808 * DAY + 1000;
        });

        let admin = Address::generate(&env);
        let token_admin_addr = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(token_admin_addr);
        let token_id = sac.address();
        let token = TokenClient::new(&env, &token_id);
        let token_admin = soroban_sdk::token::StellarAssetClient::new(&env, &token_id);

        let oracle_id = env.register(MockOracle, (DAY,));
        let oracle = MockOracleClient::new(&env, &oracle_id);

        let market_id = env.register(MarketContract, (&admin, &token_id));
        let market = MarketContractClient::new(&env, &market_id);

        EnvHarness {
            env,
            admin,
            oracle_id,
            oracle,
            token,
            token_admin,
            market_id,
            market,
        }
    }

    #[test]
    fn mint_merge_transfer_and_worked_example() {
        let h = setup();
        let andi = Address::generate(&h.env);
        let budi = Address::generate(&h.env);

        h.token_admin.mint(&andi, &10_000_000_000); // 1,000 TUSD
        h.token_admin.mint(&budi, &10_000_000_000);

        let first = h.oracle.current_period();
        let sid = h
            .market
            .create_series(&h.admin, &h.oracle_id, &FLOOR, &CAP, &first, &7, &5);
        assert_eq!(sid, 0);
        assert_eq!(h.market.series_count(), 1);

        // Mint 100 pairs = 100 * $1.00 = 100 TUSD
        let hundred = 100 * SCALE;
        h.market.mint(&andi, &sid, &hundred);
        assert_eq!(h.token.balance(&andi), 9_000_000_000);
        assert_eq!(h.token.balance(&h.market_id), 1_000_000_000);
        assert_eq!(h.market.balance(&andi, &sid, &Side::Up), hundred);
        assert_eq!(h.market.balance(&andi, &sid, &Side::Down), hundred);

        // Merge 100 pairs returns exactly 100 TUSD
        h.market.merge(&andi, &sid, &hundred);
        assert_eq!(h.token.balance(&andi), 10_000_000_000);
        assert_eq!(h.token.balance(&h.market_id), 0);
        assert_eq!(h.market.balance(&andi, &sid, &Side::Up), 0);
        assert_eq!(h.market.balance(&andi, &sid, &Side::Down), 0);

        // Worked example: Andi mints 100 pairs, sells 100 DOWN at $0.47 to Budi
        h.market.mint(&andi, &sid, &hundred);
        let offer_id = h
            .market
            .place(&andi, &sid, &Side::Down, &4_700_000, &hundred);
        assert_eq!(h.market.offers(&sid).len(), 1);

        h.market.take(&budi, &offer_id, &hundred, &4_700_000);
        assert_eq!(h.market.offers(&sid).len(), 0);
        assert_eq!(h.market.balance(&andi, &sid, &Side::Up), hundred);
        assert_eq!(h.market.balance(&andi, &sid, &Side::Down), 0);
        assert_eq!(h.market.balance(&budi, &sid, &Side::Down), hundred);

        // Self-transfer preserves balance
        h.market
            .transfer(&andi, &andi, &sid, &Side::Up, &(10 * SCALE));
        assert_eq!(h.market.balance(&andi, &sid, &Side::Up), hundred);

        // Post 7 daily prices averaging $4.03 (40_300_000)
        let prices = [
            38_300_000, 39_100_000, 39_800_000, 40_300_000, 40_800_000, 41_500_000, 42_300_000,
        ];
        for (i, price) in prices.iter().enumerate() {
            h.oracle.set_fixing(&(first + i as u32), price);
        }
        let (running_avg, counted) = h.market.running_average(&sid);
        assert_eq!(counted, 7);
        assert_eq!(running_avg, 40_300_000);

        let settled = h.market.settle(&sid);
        assert_eq!(settled.status, Status::Settled);
        assert_eq!(settled.average, 40_300_000);
        assert_eq!(settled.payout_up, 7_300_000); // $0.73
        assert_eq!(settled.periods_used, 7);

        // Andi redeems 100 UP -> $73.00; Budi redeems 100 DOWN -> $27.00
        let paid_andi = h.market.redeem(&andi, &sid);
        let paid_budi = h.market.redeem(&budi, &sid);
        assert_eq!(paid_andi, 730_000_000);
        assert_eq!(paid_budi, 270_000_000);
        assert_eq!(h.token.balance(&h.market_id), 0);
    }

    #[test]
    fn settlement_table_all_cases() {
        let h = setup();
        let u1 = Address::generate(&h.env);
        let u2 = Address::generate(&h.env);
        h.token_admin.mint(&u1, &100_000_000_000);

        // Case 1: Below floor ($3.00) with 5 fixings -> UP = $0, DOWN = $1.00
        let p0 = h.oracle.current_period();
        let s1 = h
            .market
            .create_series(&h.admin, &h.oracle_id, &FLOOR, &CAP, &p0, &7, &5);
        h.market.mint(&u1, &s1, &(10 * SCALE));
        h.market.transfer(&u1, &u2, &s1, &Side::Down, &(10 * SCALE));
        for offset in [0u32, 1, 2, 4, 6] {
            h.oracle.set_fixing(&(p0 + offset), &30_000_000);
        }
        let res1 = h.market.settle(&s1);
        assert_eq!(res1.payout_up, 0);
        assert_eq!(res1.periods_used, 5);
        assert_eq!(h.market.redeem(&u1, &s1), 0);
        assert_eq!(h.market.redeem(&u2, &s1), 100_000_000);

        // Case 2: Above cap ($4.80) with 4 fixings -> fails NotReady before grace, succeeds after 3 grace periods
        let p1 = p0 + 20;
        let s2 = h
            .market
            .create_series(&h.admin, &h.oracle_id, &FLOOR, &CAP, &p1, &7, &5);
        h.market.mint(&u1, &s2, &(10 * SCALE));
        h.market.transfer(&u1, &u2, &s2, &Side::Down, &(10 * SCALE));
        for offset in [0u32, 1, 2, 6] {
            h.oracle.set_fixing(&(p1 + offset), &48_000_000);
        }
        // Current period is still p0 (way before p1 + 6 + 3) -> NotReady even though last period p1+6 exists because only 4 < min_periods 5!
        let err = h.market.try_settle(&s2).unwrap_err().unwrap();
        assert_eq!(err, MarketError::NotReady);

        // Advance to p1 + 6 + 2 -> still NotReady
        h.env.ledger().with_mut(|li| {
            li.timestamp = ((p1 + 6 + 2) as u64) * DAY + 100;
        });
        let err = h.market.try_settle(&s2).unwrap_err().unwrap();
        assert_eq!(err, MarketError::NotReady);

        // Advance to p1 + 6 + 3 -> fallback settles on 4 fixings -> UP = $1.00, DOWN = $0
        h.env.ledger().with_mut(|li| {
            li.timestamp = ((p1 + 6 + 3) as u64) * DAY + 100;
        });
        let res2 = h.market.settle(&s2);
        assert_eq!(res2.payout_up, 10_000_000);
        assert_eq!(res2.periods_used, 4);
        assert_eq!(h.market.redeem(&u1, &s2), 100_000_000);
        assert_eq!(h.market.redeem(&u2, &s2), 0);

        // Case 3: 0 fixings after grace periods -> midpoint $0.50 UP / $0.50 DOWN
        let p2 = p1 + 30;
        let s3 = h
            .market
            .create_series(&h.admin, &h.oracle_id, &FLOOR, &CAP, &p2, &7, &5);
        h.market.mint(&u1, &s3, &(10 * SCALE));
        h.market.transfer(&u1, &u2, &s3, &Side::Down, &(10 * SCALE));
        h.env.ledger().with_mut(|li| {
            li.timestamp = ((p2 + 6 + 3) as u64) * DAY + 100;
        });
        let res3 = h.market.settle(&s3);
        assert_eq!(res3.payout_up, 5_000_000);
        assert_eq!(res3.periods_used, 0);
        assert_eq!(h.market.redeem(&u1, &s3), 50_000_000);
        assert_eq!(h.market.redeem(&u2, &s3), 50_000_000);
    }

    #[test]
    fn all_market_errors_covered() {
        let h = setup();
        let alice = Address::generate(&h.env);
        let bob = Address::generate(&h.env);
        h.token_admin.mint(&alice, &100_000_000_000);
        h.token_admin.mint(&bob, &100_000_000_000);
        let p0 = h.oracle.current_period();

        // 1: NotAdmin
        assert_eq!(
            h.market
                .try_create_series(&alice, &h.oracle_id, &FLOOR, &CAP, &p0, &7, &5)
                .unwrap_err()
                .unwrap(),
            MarketError::NotAdmin
        );

        // 2: BadSeries (cap <= floor, n_periods > 14, nonexistent series)
        assert_eq!(
            h.market
                .try_create_series(&h.admin, &h.oracle_id, &CAP, &FLOOR, &p0, &7, &5)
                .unwrap_err()
                .unwrap(),
            MarketError::BadSeries
        );
        assert_eq!(
            h.market
                .try_create_series(&h.admin, &h.oracle_id, &FLOOR, &CAP, &p0, &15, &5)
                .unwrap_err()
                .unwrap(),
            MarketError::BadSeries
        );
        assert_eq!(
            h.market.try_series(&99).unwrap_err().unwrap(),
            MarketError::BadSeries
        );

        let sid = h
            .market
            .create_series(&h.admin, &h.oracle_id, &FLOOR, &CAP, &p0, &3, &2);

        // 3: BadAmount
        assert_eq!(
            h.market.try_mint(&alice, &sid, &0).unwrap_err().unwrap(),
            MarketError::BadAmount
        );
        assert_eq!(
            h.market
                .try_place(&alice, &sid, &Side::Up, &0, &SCALE)
                .unwrap_err()
                .unwrap(),
            MarketError::BadAmount
        );

        // 4: Insufficient
        assert_eq!(
            h.market
                .try_merge(&alice, &sid, &SCALE)
                .unwrap_err()
                .unwrap(),
            MarketError::Insufficient
        );

        // 8: NotSettled
        assert_eq!(
            h.market.try_redeem(&alice, &sid).unwrap_err().unwrap(),
            MarketError::NotSettled
        );

        // 9: BadOffer & 10: NotOwner & 11: PriceTooHigh & 12: BoardFull
        assert_eq!(
            h.market.try_cancel(&alice, &999).unwrap_err().unwrap(),
            MarketError::BadOffer
        );

        h.market.mint(&alice, &sid, &(60 * SCALE));
        let oid = h
            .market
            .place(&alice, &sid, &Side::Up, &6_000_000, &(2 * SCALE));
        assert_eq!(
            h.market.try_cancel(&bob, &oid).unwrap_err().unwrap(),
            MarketError::NotOwner
        );
        assert_eq!(
            h.market
                .try_take(&bob, &oid, &SCALE, &5_000_000)
                .unwrap_err()
                .unwrap(),
            MarketError::PriceTooHigh
        );

        // Below the one-coupon minimum
        assert_eq!(
            h.market
                .try_place(&alice, &sid, &Side::Up, &5_500_000, &(SCALE - 1))
                .unwrap_err()
                .unwrap(),
            MarketError::BadAmount
        );

        // One address may hold at most 5 open offers on a board
        for _ in 1..MAX_OFFERS_PER_ADDRESS {
            h.market.place(&alice, &sid, &Side::Up, &5_500_000, &SCALE);
        }
        assert_eq!(
            h.market
                .try_place(&alice, &sid, &Side::Up, &5_500_000, &SCALE)
                .unwrap_err()
                .unwrap(),
            MarketError::BoardFull
        );

        // Other addresses fill the rest of the 50-slot board
        let mut open = MAX_OFFERS_PER_ADDRESS;
        while open < MAX_BOARD_OFFERS {
            let maker = Address::generate(&h.env);
            h.market
                .transfer(&alice, &maker, &sid, &Side::Up, &(5 * SCALE));
            for _ in 0..MAX_OFFERS_PER_ADDRESS {
                h.market.place(&maker, &sid, &Side::Up, &5_500_000, &SCALE);
                open += 1;
            }
        }
        assert_eq!(
            h.market
                .try_place(&bob, &sid, &Side::Up, &5_500_000, &SCALE)
                .unwrap_err()
                .unwrap(),
            MarketError::BoardFull
        );

        // 6: NotReady
        assert_eq!(
            h.market.try_settle(&sid).unwrap_err().unwrap(),
            MarketError::NotReady
        );

        // Settle after grace
        h.env.ledger().with_mut(|li| {
            li.timestamp = ((p0 + 2 + 3) as u64) * DAY + 100;
        });
        h.market.settle(&sid);

        // 7: AlreadySettled
        assert_eq!(
            h.market.try_settle(&sid).unwrap_err().unwrap(),
            MarketError::AlreadySettled
        );

        // 5: NotOpen (mint, place, take fail on settled; cancel, merge, redeem keep working)
        assert_eq!(
            h.market
                .try_mint(&alice, &sid, &SCALE)
                .unwrap_err()
                .unwrap(),
            MarketError::NotOpen
        );
        assert_eq!(
            h.market
                .try_place(&alice, &sid, &Side::Up, &5_000_000, &SCALE)
                .unwrap_err()
                .unwrap(),
            MarketError::NotOpen
        );
        assert_eq!(
            h.market
                .try_take(&bob, &oid, &SCALE, &6_000_000)
                .unwrap_err()
                .unwrap(),
            MarketError::NotOpen
        );

        // Cancel on settled works and returns coupons to alice, then merge & redeem work
        h.market.cancel(&alice, &oid);
        h.market.merge(&alice, &sid, &(5 * SCALE));
    }

    #[test]
    fn authorization_negative_tests() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let user = Address::generate(&env);
        let token_id = env
            .register_stellar_asset_contract_v2(Address::generate(&env))
            .address();
        let oracle_id = env.register(MockOracle, (DAY,));
        let market_id = env.register(MarketContract, (&admin, &token_id));
        let market = MarketContractClient::new(&env, &market_id);

        assert!(market
            .try_create_series(&admin, &oracle_id, &FLOOR, &CAP, &100, &7, &5)
            .is_err());
        assert!(market.try_mint(&user, &0, &SCALE).is_err());
        assert!(market.try_merge(&user, &0, &SCALE).is_err());
        assert!(market
            .try_transfer(&user, &admin, &0, &Side::Up, &SCALE)
            .is_err());
        assert!(market
            .try_place(&user, &0, &Side::Up, &5_000_000, &SCALE)
            .is_err());
        assert!(market.try_take(&user, &0, &SCALE, &5_000_000).is_err());
        assert!(market.try_cancel(&user, &0).is_err());
        assert!(market.try_redeem(&user, &0).is_err());
    }

    #[test]
    fn property_invariants_across_random_sequences() {
        let h = setup();
        let users = [
            Address::generate(&h.env),
            Address::generate(&h.env),
            Address::generate(&h.env),
            Address::generate(&h.env),
        ];
        for u in &users {
            h.token_admin.mint(u, &50_000_000_000);
        }

        let p0 = h.oracle.current_period();
        let sid = h
            .market
            .create_series(&h.admin, &h.oracle_id, &FLOOR, &CAP, &p0, &7, &5);

        // Deterministic PRNG (xorshift64)
        let mut seed: u64 = 0x9E37_79B9_7F4A_7C15;
        let mut next_u64 = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };

        let mut known_offers: [u64; 128] = [0; 128];
        let mut known_len: usize = 0;

        for step in 0..160 {
            let actor = &users[(next_u64() % 4) as usize];
            let action = next_u64() % 6;
            match action {
                0 => {
                    // Mint fractional or whole coupon amounts
                    let amt = ((next_u64() % 25) + 1) as i128 * (SCALE / 10);
                    let _ = h.market.try_mint(actor, &sid, &amt);
                }
                1 => {
                    let amt = ((next_u64() % 10) + 1) as i128 * (SCALE / 10);
                    let _ = h.market.try_merge(actor, &sid, &amt);
                }
                2 => {
                    let to = &users[(next_u64() % 4) as usize];
                    let side = if next_u64() % 2 == 0 {
                        Side::Up
                    } else {
                        Side::Down
                    };
                    let amt = ((next_u64() % 10) + 1) as i128 * (SCALE / 10);
                    let _ = h.market.try_transfer(actor, to, &sid, &side, &amt);
                }
                3 => {
                    let side = if next_u64() % 2 == 0 {
                        Side::Up
                    } else {
                        Side::Down
                    };
                    let price = ((next_u64() % 90) + 10) as i128 * 100_000;
                    // 0.5 to 2.4 coupons: some fall under the one-coupon minimum and must be refused
                    let amt = ((next_u64() % 20) + 5) as i128 * (SCALE / 10);
                    if let Ok(Ok(oid)) = h.market.try_place(actor, &sid, &side, &price, &amt) {
                        if known_len < known_offers.len() {
                            known_offers[known_len] = oid;
                            known_len += 1;
                        }
                    }
                }
                4 => {
                    if known_len > 0 {
                        let oid = known_offers[(next_u64() as usize) % known_len];
                        let amt = ((next_u64() % 8) + 1) as i128 * (SCALE / 10);
                        let _ = h.market.try_take(actor, &oid, &amt, &10_000_000);
                    }
                }
                _ => {
                    if known_len > 0 {
                        let oid = known_offers[(next_u64() as usize) % known_len];
                        let _ = h.market.try_cancel(actor, &oid);
                    }
                }
            }

            // Check Invariant 1 & 2 at every single step
            let s = h.market.series(&sid);
            let board = h.market.offers(&sid);
            let mut sum_up = 0i128;
            let mut sum_down = 0i128;
            for u in &users {
                sum_up += h.market.balance(u, &sid, &Side::Up);
                sum_down += h.market.balance(u, &sid, &Side::Down);
            }
            let mut open_per_user = [0u32; 4];
            for oid in board.iter() {
                let off = h.market.offer(&oid).expect("board offer must exist");
                assert!(off.amount > 0);
                let who = users.iter().position(|u| *u == off.owner).unwrap();
                open_per_user[who] += 1;
                assert!(open_per_user[who] <= MAX_OFFERS_PER_ADDRESS);
                match off.side {
                    Side::Up => sum_up += off.amount,
                    Side::Down => sum_down += off.amount,
                }
            }
            assert_eq!(sum_up, s.pairs, "UP invariant violated at step {}", step);
            assert_eq!(
                sum_down, s.pairs,
                "DOWN invariant violated at step {}",
                step
            );
            let required_collat = mul_div_up(s.pairs, s.cap - s.floor);
            assert!(
                h.token.balance(&h.market_id) >= required_collat,
                "Collateral invariant violated at step {}",
                step
            );
        }

        // Settle with real-looking 7 fixings
        for i in 0..7u32 {
            h.oracle
                .set_fixing(&(p0 + i), &(37_123_456 + (i as i128) * 654_321));
        }
        let settled = h.market.settle(&sid);
        assert_eq!(settled.status, Status::Settled);

        // Cancel all remaining open offers and redeem all holders
        let open_board = h.market.offers(&sid);
        for oid in open_board.iter() {
            let off = h.market.offer(&oid).unwrap();
            h.market.cancel(&off.owner, &oid);
        }
        assert_eq!(h.market.offers(&sid).len(), 0);

        for u in &users {
            let up = h.market.balance(u, &sid, &Side::Up);
            let down = h.market.balance(u, &sid, &Side::Down);
            if up > 0 || down > 0 {
                h.market.redeem(u, &sid);
            }
            assert_eq!(h.market.balance(u, &sid, &Side::Up), 0);
            assert_eq!(h.market.balance(u, &sid, &Side::Down), 0);
        }

        // After every holder redeems, market holds only non-negative rounding dust (< 1 TUSD)
        let dust = h.token.balance(&h.market_id);
        assert!((0..SCALE).contains(&dust), "excess dust: {}", dust);
    }
}

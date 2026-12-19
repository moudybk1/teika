#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token::TokenInterface,
    Address, Env, MuxedAddress, String,
};

pub const DECIMALS: u32 = 7;
pub const FAUCET_AMOUNT: i128 = 10_000_000_000; // 1,000.0000000 TUSD

const INSTANCE_LIFETIME_THRESHOLD: u32 = 100_000;
const INSTANCE_BUMP_AMOUNT: u32 = 518_400;
const BALANCE_LIFETIME_THRESHOLD: u32 = 100_000;
const BALANCE_BUMP_AMOUNT: u32 = 518_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum TusdError {
    NegativeAmount = 1,
    InsufficientBalance = 2,
    InsufficientAllowance = 3,
    InvalidExpiration = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AllowanceDataKey {
    pub from: Address,
    pub spender: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AllowanceValue {
    pub amount: i128,
    pub expiration_ledger: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Balance(Address),
    Allowance(AllowanceDataKey),
}

#[contractevent(topics = ["mint"], data_format = "single-value")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FaucetMint {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(topics = ["transfer"], data_format = "single-value")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TransferEvent {
    #[topic]
    pub from: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(topics = ["approve"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ApproveEvent {
    #[topic]
    pub from: Address,
    #[topic]
    pub spender: Address,
    pub amount: i128,
    pub expiration_ledger: u32,
}

#[contractevent(topics = ["burn"], data_format = "single-value")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BurnEvent {
    #[topic]
    pub from: Address,
    pub amount: i128,
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
}

fn read_balance(env: &Env, addr: &Address) -> i128 {
    let key = DataKey::Balance(addr.clone());
    if let Some(bal) = env.storage().persistent().get::<DataKey, i128>(&key) {
        env.storage().persistent().extend_ttl(
            &key,
            BALANCE_LIFETIME_THRESHOLD,
            BALANCE_BUMP_AMOUNT,
        );
        bal
    } else {
        0
    }
}

fn write_balance(env: &Env, addr: &Address, amount: i128) {
    let key = DataKey::Balance(addr.clone());
    env.storage().persistent().set(&key, &amount);
    env.storage()
        .persistent()
        .extend_ttl(&key, BALANCE_LIFETIME_THRESHOLD, BALANCE_BUMP_AMOUNT);
}

fn spend_balance(env: &Env, addr: &Address, amount: i128) {
    let bal = read_balance(env, addr);
    if bal < amount {
        panic!("insufficient balance");
    }
    let next = bal.checked_sub(amount).expect("balance underflow");
    write_balance(env, addr, next);
}

fn receive_balance(env: &Env, addr: &Address, amount: i128) {
    let bal = read_balance(env, addr);
    let next = bal.checked_add(amount).expect("balance overflow");
    write_balance(env, addr, next);
}

fn read_allowance(env: &Env, from: &Address, spender: &Address) -> AllowanceValue {
    let key = DataKey::Allowance(AllowanceDataKey {
        from: from.clone(),
        spender: spender.clone(),
    });
    if let Some(val) = env
        .storage()
        .temporary()
        .get::<DataKey, AllowanceValue>(&key)
    {
        if val.expiration_ledger < env.ledger().sequence() {
            AllowanceValue {
                amount: 0,
                expiration_ledger: val.expiration_ledger,
            }
        } else {
            val
        }
    } else {
        AllowanceValue {
            amount: 0,
            expiration_ledger: 0,
        }
    }
}

fn write_allowance(
    env: &Env,
    from: &Address,
    spender: &Address,
    amount: i128,
    expiration_ledger: u32,
) {
    let key = DataKey::Allowance(AllowanceDataKey {
        from: from.clone(),
        spender: spender.clone(),
    });
    let val = AllowanceValue {
        amount,
        expiration_ledger,
    };
    env.storage().temporary().set(&key, &val);
    if amount > 0 {
        let live_for = expiration_ledger
            .checked_sub(env.ledger().sequence())
            .expect("invalid expiration ledger");
        env.storage()
            .temporary()
            .extend_ttl(&key, live_for, live_for);
    }
}

fn spend_allowance(env: &Env, from: &Address, spender: &Address, amount: i128) {
    let allowance = read_allowance(env, from, spender);
    if allowance.amount < amount {
        panic!("insufficient allowance");
    }
    let next = allowance
        .amount
        .checked_sub(amount)
        .expect("allowance underflow");
    write_allowance(env, from, spender, next, allowance.expiration_ledger);
}

fn check_non_negative(amount: i128) {
    if amount < 0 {
        panic!("negative amount is not allowed");
    }
}

#[contract]
pub struct TusdContract;

#[contractimpl]
impl TusdContract {
    pub fn __constructor(env: Env) {
        extend_instance(&env);
    }

    /// Public testnet faucet: mints 1,000 TUSD (10_000_000_000 base units) to `to`.
    /// Callable by anyone (spec 5.4): it can only add test dollars, never move them.
    pub fn faucet(env: Env, to: Address) -> i128 {
        extend_instance(&env);
        receive_balance(&env, &to, FAUCET_AMOUNT);
        FaucetMint {
            to: to.clone(),
            amount: FAUCET_AMOUNT,
        }
        .publish(&env);
        read_balance(&env, &to)
    }
}

#[contractimpl]
impl TokenInterface for TusdContract {
    fn allowance(env: Env, from: Address, spender: Address) -> i128 {
        extend_instance(&env);
        read_allowance(&env, &from, &spender).amount
    }

    fn approve(env: Env, from: Address, spender: Address, amount: i128, expiration_ledger: u32) {
        from.require_auth();
        check_non_negative(amount);
        extend_instance(&env);
        if amount > 0 && expiration_ledger < env.ledger().sequence() {
            panic!("expiration_ledger is less than ledger seq when amount > 0");
        }
        write_allowance(&env, &from, &spender, amount, expiration_ledger);
        ApproveEvent {
            from,
            spender,
            amount,
            expiration_ledger,
        }
        .publish(&env);
    }

    fn balance(env: Env, id: Address) -> i128 {
        extend_instance(&env);
        read_balance(&env, &id)
    }

    fn transfer(env: Env, from: Address, to: MuxedAddress, amount: i128) {
        from.require_auth();
        check_non_negative(amount);
        extend_instance(&env);
        let to_addr = to.address();
        spend_balance(&env, &from, amount);
        receive_balance(&env, &to_addr, amount);
        TransferEvent {
            from,
            to: to_addr,
            amount,
        }
        .publish(&env);
    }

    fn transfer_from(env: Env, spender: Address, from: Address, to: Address, amount: i128) {
        spender.require_auth();
        check_non_negative(amount);
        extend_instance(&env);
        spend_allowance(&env, &from, &spender, amount);
        spend_balance(&env, &from, amount);
        receive_balance(&env, &to, amount);
        TransferEvent { from, to, amount }.publish(&env);
    }

    fn burn(env: Env, from: Address, amount: i128) {
        from.require_auth();
        check_non_negative(amount);
        extend_instance(&env);
        spend_balance(&env, &from, amount);
        BurnEvent { from, amount }.publish(&env);
    }

    fn burn_from(env: Env, spender: Address, from: Address, amount: i128) {
        spender.require_auth();
        check_non_negative(amount);
        extend_instance(&env);
        spend_allowance(&env, &from, &spender, amount);
        spend_balance(&env, &from, amount);
        BurnEvent { from, amount }.publish(&env);
    }

    fn decimals(_env: Env) -> u32 {
        DECIMALS
    }

    fn name(env: Env) -> String {
        String::from_str(&env, "Teika Test Dollar")
    }

    fn symbol(env: Env) -> String {
        String::from_str(&env, "TUSD")
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        token::Client as TokenClient,
        Env,
    };

    #[test]
    fn faucet_and_metadata_work() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(TusdContract, ());
        let client = TusdContractClient::new(&env, &contract_id);
        let token = TokenClient::new(&env, &contract_id);

        assert_eq!(token.decimals(), 7);
        assert_eq!(token.name(), String::from_str(&env, "Teika Test Dollar"));
        assert_eq!(token.symbol(), String::from_str(&env, "TUSD"));

        let alice = Address::generate(&env);
        let bal = client.faucet(&alice);
        assert_eq!(bal, FAUCET_AMOUNT);
        assert_eq!(token.balance(&alice), FAUCET_AMOUNT);

        let bal2 = client.faucet(&alice);
        assert_eq!(bal2, FAUCET_AMOUNT * 2);
    }

    #[test]
    fn transfer_approve_transfer_from_and_burn() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(TusdContract, ());
        let client = TusdContractClient::new(&env, &contract_id);
        let token = TokenClient::new(&env, &contract_id);

        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        let spender = Address::generate(&env);

        client.faucet(&alice);
        token.transfer(&alice, &bob, &2_500_000_000);
        assert_eq!(token.balance(&alice), 7_500_000_000);
        assert_eq!(token.balance(&bob), 2_500_000_000);

        // Self-transfer preserves balance
        token.transfer(&bob, &bob, &500_000_000);
        assert_eq!(token.balance(&bob), 2_500_000_000);

        let exp = env.ledger().sequence() + 100;
        token.approve(&alice, &spender, &1_000_000_000, &exp);
        assert_eq!(token.allowance(&alice, &spender), 1_000_000_000);

        token.transfer_from(&spender, &alice, &bob, &400_000_000);
        assert_eq!(token.allowance(&alice, &spender), 600_000_000);
        assert_eq!(token.balance(&bob), 2_900_000_000);

        token.burn_from(&spender, &alice, &100_000_000);
        assert_eq!(token.allowance(&alice, &spender), 500_000_000);
        assert_eq!(token.balance(&alice), 7_000_000_000);

        token.burn(&bob, &900_000_000);
        assert_eq!(token.balance(&bob), 2_000_000_000);
    }

    #[test]
    #[should_panic(expected = "insufficient allowance")]
    fn expired_allowance_is_rejected() {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(TusdContract, ());
        let client = TusdContractClient::new(&env, &contract_id);
        let token = TokenClient::new(&env, &contract_id);

        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        let spender = Address::generate(&env);

        client.faucet(&alice);
        let exp = env.ledger().sequence() + 10;
        token.approve(&alice, &spender, &500_000_000, &exp);

        env.ledger().with_mut(|li| {
            li.sequence_number = exp + 1;
        });

        token.transfer_from(&spender, &alice, &bob, &100_000_000);
    }

    #[test]
    fn faucet_is_callable_by_anyone() {
        // No mock_all_auths: nobody signs, and the faucet still mints to `to`.
        let env = Env::default();
        let contract_id = env.register(TusdContract, ());
        let client = TusdContractClient::new(&env, &contract_id);
        let alice = Address::generate(&env);
        assert_eq!(client.faucet(&alice), FAUCET_AMOUNT);
    }

    #[test]
    #[should_panic]
    fn transfer_requires_auth() {
        let env = Env::default();
        let contract_id = env.register(TusdContract, ());
        let token = TokenClient::new(&env, &contract_id);
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        token.transfer(&alice, &bob, &1);
    }
}

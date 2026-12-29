//! Which servers know a local account, so that its `Delete` goes to them
//! rather than to every server known: Mastodon's `AccountReachFilter`, read
//! and written in `public.account_reach_filters` exactly as Mastodon does,
//! so that a database moved between the two keeps every account's history.
//!
//! A row is made with each local account while actor fetches must be signed
//! ([`create_for`]), and every signed fetch of the actor adds the
//! requester's inbox host to it ([`record_reach_for`]); a fetch while they
//! need not be signed deletes it, since a server could then have learnt of
//! the account without saying who it is. The hosts are kept in Bloom
//! filters, as the `bloom_fit` gem (1.2) lays them out and hashes them, in
//! a MessagePack array of `[size, hashes, bitmap]` triples:
//! [`BloomFit`] reproduces the gem's `CBloomFilter` bit for bit.
//!
//! Mastodon queues each host in Redis (`account_reach:<id>:to_add`) and
//! folds the queue into the row five minutes later; eunha folds a host in
//! as the actor is served, under the row's lock, and only when the filter
//! does not already hold it. What a Mastodon process queued and had not yet
//! folded in is folded in when the filter is next used.
//!
//! Mastodon: app/models/account_reach_filter.rb
//! Mastodon: app/workers/update_account_reach_worker.rb

use anyhow::Result;

use crate::state::AppState;

/// `TARGET_FALSE_POSITIVE_RATE`: each filter's, while it is not the last
/// size there is.
pub const TARGET_FALSE_POSITIVE_RATE: f64 = 0.0001;

/// `TARGET_SATURATION_FALSE_POSITIVE_RATE`: past this the largest filter is
/// not worth keeping, and the account's reach is everywhere.
pub const TARGET_SATURATION_FALSE_POSITIVE_RATE: f64 = 0.75;

/// `BLOOM_FILTER_TARGET_CAPACITIES`: the capacity of each filter added as
/// the one before fills.
pub const BLOOM_FILTER_TARGET_CAPACITIES: [u32; 6] = [50, 100, 350, 1_000, 1_500, 5_000];

/// The `bloom_fit` gem's salts, one per hash function: the CRC-32 table.
const SALTS: [u32; 256] = [
    0x00000000, 0x77073096, 0xee0e612c, 0x990951ba, 0x076dc419, 0x706af48f, 0xe963a535, 0x9e6495a3,
    0x0edb8832, 0x79dcb8a4, 0xe0d5e91e, 0x97d2d988, 0x09b64c2b, 0x7eb17cbd, 0xe7b82d07, 0x90bf1d91,
    0x1db71064, 0x6ab020f2, 0xf3b97148, 0x84be41de, 0x1adad47d, 0x6ddde4eb, 0xf4d4b551, 0x83d385c7,
    0x136c9856, 0x646ba8c0, 0xfd62f97a, 0x8a65c9ec, 0x14015c4f, 0x63066cd9, 0xfa0f3d63, 0x8d080df5,
    0x3b6e20c8, 0x4c69105e, 0xd56041e4, 0xa2677172, 0x3c03e4d1, 0x4b04d447, 0xd20d85fd, 0xa50ab56b,
    0x35b5a8fa, 0x42b2986c, 0xdbbbc9d6, 0xacbcf940, 0x32d86ce3, 0x45df5c75, 0xdcd60dcf, 0xabd13d59,
    0x26d930ac, 0x51de003a, 0xc8d75180, 0xbfd06116, 0x21b4f4b5, 0x56b3c423, 0xcfba9599, 0xb8bda50f,
    0x2802b89e, 0x5f058808, 0xc60cd9b2, 0xb10be924, 0x2f6f7c87, 0x58684c11, 0xc1611dab, 0xb6662d3d,
    0x76dc4190, 0x01db7106, 0x98d220bc, 0xefd5102a, 0x71b18589, 0x06b6b51f, 0x9fbfe4a5, 0xe8b8d433,
    0x7807c9a2, 0x0f00f934, 0x9609a88e, 0xe10e9818, 0x7f6a0dbb, 0x086d3d2d, 0x91646c97, 0xe6635c01,
    0x6b6b51f4, 0x1c6c6162, 0x856530d8, 0xf262004e, 0x6c0695ed, 0x1b01a57b, 0x8208f4c1, 0xf50fc457,
    0x65b0d9c6, 0x12b7e950, 0x8bbeb8ea, 0xfcb9887c, 0x62dd1ddf, 0x15da2d49, 0x8cd37cf3, 0xfbd44c65,
    0x4db26158, 0x3ab551ce, 0xa3bc0074, 0xd4bb30e2, 0x4adfa541, 0x3dd895d7, 0xa4d1c46d, 0xd3d6f4fb,
    0x4369e96a, 0x346ed9fc, 0xad678846, 0xda60b8d0, 0x44042d73, 0x33031de5, 0xaa0a4c5f, 0xdd0d7cc9,
    0x5005713c, 0x270241aa, 0xbe0b1010, 0xc90c2086, 0x5768b525, 0x206f85b3, 0xb966d409, 0xce61e49f,
    0x5edef90e, 0x29d9c998, 0xb0d09822, 0xc7d7a8b4, 0x59b33d17, 0x2eb40d81, 0xb7bd5c3b, 0xc0ba6cad,
    0xedb88320, 0x9abfb3b6, 0x03b6e20c, 0x74b1d29a, 0xead54739, 0x9dd277af, 0x04db2615, 0x73dc1683,
    0xe3630b12, 0x94643b84, 0x0d6d6a3e, 0x7a6a5aa8, 0xe40ecf0b, 0x9309ff9d, 0x0a00ae27, 0x7d079eb1,
    0xf00f9344, 0x8708a3d2, 0x1e01f268, 0x6906c2fe, 0xf762575d, 0x806567cb, 0x196c3671, 0x6e6b06e7,
    0xfed41b76, 0x89d32be0, 0x10da7a5a, 0x67dd4acc, 0xf9b9df6f, 0x8ebeeff9, 0x17b7be43, 0x60b08ed5,
    0xd6d6a3e8, 0xa1d1937e, 0x38d8c2c4, 0x4fdff252, 0xd1bb67f1, 0xa6bc5767, 0x3fb506dd, 0x48b2364b,
    0xd80d2bda, 0xaf0a1b4c, 0x36034af6, 0x41047a60, 0xdf60efc3, 0xa867df55, 0x316e8eef, 0x4669be79,
    0xcb61b38c, 0xbc66831a, 0x256fd2a0, 0x5268e236, 0xcc0c7795, 0xbb0b4703, 0x220216b9, 0x5505262f,
    0xc5ba3bbe, 0xb2bd0b28, 0x2bb45a92, 0x5cb36a04, 0xc2d7ffa7, 0xb5d0cf31, 0x2cd99e8b, 0x5bdeae1d,
    0x9b64c2b0, 0xec63f226, 0x756aa39c, 0x026d930a, 0x9c0906a9, 0xeb0e363f, 0x72076785, 0x05005713,
    0x95bf4a82, 0xe2b87a14, 0x7bb12bae, 0x0cb61b38, 0x92d28e9b, 0xe5d5be0d, 0x7cdcefb7, 0x0bdbdf21,
    0x86d3d2d4, 0xf1d4e242, 0x68ddb3f8, 0x1fda836e, 0x81be16cd, 0xf6b9265b, 0x6fb077e1, 0x18b74777,
    0x88085ae6, 0xff0f6a70, 0x66063bca, 0x11010b5c, 0x8f659eff, 0xf862ae69, 0x616bffd3, 0x166ccf45,
    0xa00ae278, 0xd70dd2ee, 0x4e048354, 0x3903b3c2, 0xa7672661, 0xd06016f7, 0x4969474d, 0x3e6e77db,
    0xaed16a4a, 0xd9d65adc, 0x40df0b66, 0x37d83bf0, 0xa9bcae53, 0xdebb9ec5, 0x47b2cf7f, 0x30b5ffe9,
    0xbdbdf21c, 0xcabac28a, 0x53b39330, 0x24b4a3a6, 0xbad03605, 0xcdd70693, 0x54de5729, 0x23d967bf,
    0xb3667a2e, 0xc4614ab8, 0x5d681b02, 0x2a6f2b94, 0xb40bbe37, 0xc30c8ea1, 0x5a05df1b, 0x2d02ef8d,
];

/// The `bloom_fit` gem's `BloomFit`, over its native `CBloomFilter`: `m`
/// bits, each key set at `k` of them, held in `(m + 15) / 8` bytes (one
/// byte more than the bits need, as the gem keeps it) with bit `i` at
/// `1 << i % 8` of byte `i / 8`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BloomFit {
    m: u32,
    k: u32,
    bitmap: Vec<u8>,
}

/// Why a stored filter could not be read.
#[derive(Debug, thiserror::Error)]
#[error("account reach filter: {0}")]
pub struct DecodeError(&'static str);

impl BloomFit {
    /// `BloomFit.new(capacity:, false_positive_rate:)`: `m` the bits that
    /// many keys need for that rate, and `k` from `m` divided by the
    /// capacity in whole numbers, as Ruby divides two integers.
    #[must_use]
    pub fn with_capacity(capacity: u32, false_positive_rate: f64) -> Self {
        let ln2 = 2f64.ln();
        let size = (-f64::from(capacity) * false_positive_rate.ln() / (ln2 * ln2)).ceil();
        // Both are below `u32::MAX` for every capacity Mastodon asks for.
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let size = size as u32;
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let hashes = (f64::from(size / capacity) * ln2).ceil() as u32;
        Self::new(size, hashes)
    }

    /// `BloomFit.new(size:, hashes:)`, empty.
    ///
    /// # Panics
    ///
    /// When `size` is zero, or `hashes` is zero or more than the 256 the gem
    /// has salts for, as `CBloomFilter` raises.
    #[must_use]
    pub fn new(size: u32, hashes: u32) -> Self {
        assert!(size >= 1 && size <= i32::MAX as u32 - 15, "bit length");
        assert!((1..=SALTS.len() as u32).contains(&hashes), "hash length");
        Self {
            m: size,
            k: hashes,
            bitmap: vec![0; (size as usize + 15) / 8],
        }
    }

    /// `marshal_load([size, hashes, bitmap])`: refused, as `CBloomFilter`
    /// refuses it, when the size or the number of hashes is out of range or
    /// the bitmap is not the length the size gives. The bits past the size
    /// are cleared.
    fn load(size: u64, hashes: u64, bitmap: &[u8]) -> Result<Self, DecodeError> {
        let size = u32::try_from(size)
            .ok()
            .filter(|size| (1..=i32::MAX as u32 - 15).contains(size))
            .ok_or(DecodeError("bit length out of range"))?;
        let hashes = u32::try_from(hashes)
            .ok()
            .filter(|hashes| (1..=SALTS.len() as u32).contains(hashes))
            .ok_or(DecodeError("hash length out of range"))?;
        let mut filter = Self::new(size, hashes);
        if bitmap.len() != filter.bitmap.len() {
            return Err(DecodeError("bitmap length does not match its size"));
        }
        filter.bitmap.copy_from_slice(bitmap);
        // `bf_clear_padding_bits`.
        let full = (size / 8) as usize;
        let mut rest = full;
        if size % 8 > 0 {
            filter.bitmap[full] &= (1u8 << (size % 8)) - 1;
            rest += 1;
        }
        filter.bitmap[rest..].fill(0);
        Ok(filter)
    }

    /// `m`: the filter's width in bits.
    #[must_use]
    pub fn size(&self) -> u32 {
        self.m
    }

    /// `k`: how many bits each key sets.
    #[must_use]
    pub fn hashes(&self) -> u32 {
        self.k
    }

    /// `bitmap`: the bits, as the gem stores them.
    #[must_use]
    pub fn bitmap(&self) -> &[u8] {
        &self.bitmap
    }

    /// The bits `key` sets: djb2 over its bytes, in an `unsigned long` (64
    /// bits on every platform Mastodon runs on), exclusive-or each salt, modulo
    /// the width.
    fn indexes(&self, key: &[u8]) -> impl Iterator<Item = usize> + '_ {
        let hash = key.iter().fold(5381u64, |hash, &byte| {
            (hash << 5).wrapping_add(hash).wrapping_add(u64::from(byte))
        });
        SALTS[..self.k as usize]
            .iter()
            .map(move |&salt| ((hash ^ u64::from(salt)) % u64::from(self.m)) as usize)
    }

    /// `add`.
    pub fn add(&mut self, key: &[u8]) {
        for index in self.indexes(key).collect::<Vec<_>>() {
            self.bitmap[index / 8] |= 1 << (index % 8);
        }
    }

    /// `include?`: whether `key` may have been added; never false for one
    /// that was.
    #[must_use]
    pub fn include(&self, key: &[u8]) -> bool {
        self.indexes(key)
            .all(|index| self.bitmap[index / 8] >> (index % 8) & 1 == 1)
    }

    /// `set_bits`: how many bits are set.
    #[must_use]
    pub fn set_bits(&self) -> u32 {
        self.bitmap.iter().map(|byte| byte.count_ones()).sum()
    }

    /// `empty?` (and `blank?`): no bit set.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.bitmap.iter().all(|&byte| byte == 0)
    }
}

/// An account's reach, as an `AccountReachFilter` row holds it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReachFilter {
    /// `salt`: prefixed to each host, `<salt>:<host>`, so that the same
    /// host sets different bits in each account's filter.
    pub salt: String,
    /// `saturated`: the account reaches too many servers to tell them
    /// apart, so it reaches every one.
    pub saturated: bool,
    /// `bloom_filters`: smallest first; only the last is added to.
    pub filters: Vec<BloomFit>,
}

impl ReachFilter {
    /// A new, empty filter, with `set_salt`'s four random letters and digits
    /// (`SecureRandom.alphanumeric(4)`).
    #[must_use]
    pub fn new() -> Self {
        use rand::RngExt as _;

        Self {
            salt: rand::rng()
                .sample_iter(rand::distr::Alphanumeric)
                .take(4)
                .map(char::from)
                .collect(),
            saturated: false,
            filters: Vec::new(),
        }
    }

    /// The row's `salt`, `saturated` and `bloom_filter`, through
    /// `BloomFilterSerializer.load`: no bytes are no filters; a lone
    /// `[size, hashes, bitmap]` is how an earlier version stored one.
    ///
    /// # Errors
    ///
    /// When the bytes are not filters the gem could load.
    pub fn load(
        salt: String,
        saturated: bool,
        bloom_filter: Option<&[u8]>,
    ) -> Result<Self, DecodeError> {
        let filters = match bloom_filter {
            None => Vec::new(),
            Some(bytes) => msgpack::decode_filters(bytes)?,
        };
        Ok(Self {
            salt,
            saturated,
            filters,
        })
    }

    /// `BloomFilterSerializer.dump`: none when there is no filter, else
    /// each filter's `marshal_dump` in a MessagePack array.
    #[must_use]
    pub fn dump(&self) -> Option<Vec<u8>> {
        (!self.filters.is_empty()).then(|| msgpack::encode_filters(&self.filters))
    }

    fn key(&self, host: &str) -> Vec<u8> {
        format!("{}:{host}", self.salt).into_bytes()
    }

    /// `include?`: whether the account may reach `host`; always, once
    /// saturated.
    #[must_use]
    pub fn include(&self, host: &str) -> bool {
        if self.saturated {
            return true;
        }
        let key = self.key(host);
        self.filters.iter().any(|filter| filter.include(&key))
    }

    /// `add`, with Mastodon's capacities.
    pub fn add<'a>(&mut self, hosts: impl IntoIterator<Item = &'a str>) {
        self.add_with(&BLOOM_FILTER_TARGET_CAPACITIES, hosts);
    }

    /// `add` with the capacities given, as Mastodon's tests stub them: each
    /// host not already held goes into the last filter; when that has more
    /// bits set than its target rate allows, a filter of the next capacity
    /// follows it, and past the last capacity, at the saturation rate, the
    /// filters are dropped and the account is saturated.
    pub fn add_with<'a>(&mut self, capacities: &[u32], hosts: impl IntoIterator<Item = &'a str>) {
        if self.saturated {
            return;
        }
        let mut hosts = hosts.into_iter().peekable();
        if hosts.peek().is_none() {
            return;
        }
        if self.filters.is_empty() {
            self.filters.push(BloomFit::with_capacity(
                capacities[0],
                TARGET_FALSE_POSITIVE_RATE,
            ));
        }
        let threshold = |filters: &[BloomFit]| {
            let last = filters.last().expect("a filter");
            let rate = if filters.len() >= capacities.len() {
                TARGET_SATURATION_FALSE_POSITIVE_RATE
            } else {
                TARGET_FALSE_POSITIVE_RATE
            };
            rate.powf(1.0 / f64::from(last.k)) * f64::from(last.m)
        };
        let mut next_filter_class = self.filters.len();
        let mut limit = threshold(&self.filters);
        for host in hosts {
            if self.include(host) {
                continue;
            }
            let key = self.key(host);
            let last = self.filters.last_mut().expect("a filter");
            last.add(&key);
            if f64::from(last.set_bits()) < limit {
                continue;
            }
            if next_filter_class < capacities.len() {
                self.filters.push(BloomFit::with_capacity(
                    capacities[next_filter_class],
                    TARGET_FALSE_POSITIVE_RATE,
                ));
                next_filter_class = self.filters.len();
                limit = threshold(&self.filters);
            } else {
                // `update!(saturated: true, bloom_filter: nil)`.
                self.saturated = true;
                self.filters.clear();
                break;
            }
        }
    }

    /// `filter_inboxes`, once the queued hosts are in: every inbox when
    /// saturated, none when nothing was ever added, and otherwise those whose
    /// host the filter may hold, or whose address has no host to look for.
    #[must_use]
    pub fn filter_inboxes(&self, inboxes: Vec<String>) -> Vec<String> {
        if self.saturated {
            return inboxes;
        }
        if self.filters.iter().all(BloomFit::is_empty) {
            return Vec::new();
        }
        inboxes
            .into_iter()
            .filter(|inbox| host_of(inbox).is_none_or(|host| self.include(&host)))
            .collect()
    }
}

impl Default for ReachFilter {
    fn default() -> Self {
        Self::new()
    }
}

/// `Addressable::URI.parse(url).normalized_host`: the host in lower case,
/// in its ASCII form, without a single trailing dot, and without the port.
#[must_use]
pub fn host_of(url: &str) -> Option<String> {
    let url = url::Url::parse(url).ok()?;
    let host = url.host_str().filter(|host| !host.is_empty())?;
    ojak::origin::normalize_host(host, ojak::origin::Port::Drop)
        .or_else(|| Some(host.to_ascii_lowercase()))
}

/// The MessagePack `msgpack` gem writes and reads the filters in.
mod msgpack {
    use crate::accounts::reach_filter::{BloomFit, DecodeError};

    fn uint(out: &mut Vec<u8>, value: u32) {
        match value {
            0..=0x7f => out.push(value as u8),
            0x80..=0xff => out.extend([0xcc, value as u8]),
            0x100..=0xffff => {
                out.push(0xcd);
                out.extend((value as u16).to_be_bytes());
            }
            _ => {
                out.push(0xce);
                out.extend(value.to_be_bytes());
            }
        }
    }

    fn array(out: &mut Vec<u8>, len: usize) {
        match len {
            0..=15 => out.push(0x90 | len as u8),
            16..=0xffff => {
                out.push(0xdc);
                out.extend((len as u16).to_be_bytes());
            }
            _ => {
                out.push(0xdd);
                out.extend((len as u32).to_be_bytes());
            }
        }
    }

    /// A binary string, as the gem packs one in `ASCII-8BIT`.
    fn bin(out: &mut Vec<u8>, bytes: &[u8]) {
        match bytes.len() {
            0..=0xff => out.extend([0xc4, bytes.len() as u8]),
            0x100..=0xffff => {
                out.push(0xc5);
                out.extend((bytes.len() as u16).to_be_bytes());
            }
            len => {
                out.push(0xc6);
                out.extend((len as u32).to_be_bytes());
            }
        }
        out.extend(bytes);
    }

    pub(super) fn encode_filters(filters: &[BloomFit]) -> Vec<u8> {
        let mut out = Vec::new();
        array(&mut out, filters.len());
        for filter in filters {
            array(&mut out, 3);
            uint(&mut out, filter.m);
            uint(&mut out, filter.k);
            bin(&mut out, &filter.bitmap);
        }
        out
    }

    /// What one MessagePack value is, as far as the filters need.
    enum Value<'a> {
        Array(usize),
        Uint(u64),
        Bytes(&'a [u8]),
    }

    struct Reader<'a> {
        bytes: &'a [u8],
    }

    impl<'a> Reader<'a> {
        fn take(&mut self, len: usize) -> Result<&'a [u8], DecodeError> {
            if self.bytes.len() < len {
                return Err(DecodeError("truncated"));
            }
            let (taken, rest) = self.bytes.split_at(len);
            self.bytes = rest;
            Ok(taken)
        }

        fn be(&mut self, len: usize) -> Result<u64, DecodeError> {
            Ok(self
                .take(len)?
                .iter()
                .fold(0, |value, &byte| value << 8 | u64::from(byte)))
        }

        fn next(&mut self) -> Result<Value<'a>, DecodeError> {
            let tag = self.take(1)?[0];
            let length = |reader: &mut Self, len| {
                usize::try_from(reader.be(len)?).map_err(|_| DecodeError("too long"))
            };
            Ok(match tag {
                0x00..=0x7f => Value::Uint(u64::from(tag)),
                0x90..=0x9f => Value::Array(usize::from(tag & 0x0f)),
                0xdc => Value::Array(length(self, 2)?),
                0xdd => Value::Array(length(self, 4)?),
                0xcc => Value::Uint(self.be(1)?),
                0xcd => Value::Uint(self.be(2)?),
                0xce => Value::Uint(self.be(4)?),
                0xcf => Value::Uint(self.be(8)?),
                // A non-negative signed integer is the same number.
                0xd0..=0xd3 => {
                    let len = 1 << (tag - 0xd0);
                    let raw = self.be(len)?;
                    let bits = len * 8;
                    if raw >> (bits - 1) & 1 == 1 {
                        return Err(DecodeError("negative integer"));
                    }
                    Value::Uint(raw)
                }
                // `bin`, or a `str` as a gem that packs strings so writes it.
                0xa0..=0xbf => Value::Bytes(self.take(usize::from(tag & 0x1f))?),
                0xc4 | 0xd9 => {
                    let len = length(self, 1)?;
                    Value::Bytes(self.take(len)?)
                }
                0xc5 | 0xda => {
                    let len = length(self, 2)?;
                    Value::Bytes(self.take(len)?)
                }
                0xc6 | 0xdb => {
                    let len = length(self, 4)?;
                    Value::Bytes(self.take(len)?)
                }
                _ => return Err(DecodeError("unexpected value")),
            })
        }

        fn uint(&mut self) -> Result<u64, DecodeError> {
            match self.next()? {
                Value::Uint(value) => Ok(value),
                _ => Err(DecodeError("expected an integer")),
            }
        }

        fn bytes(&mut self) -> Result<&'a [u8], DecodeError> {
            match self.next()? {
                Value::Bytes(bytes) => Ok(bytes),
                _ => Err(DecodeError("expected a bitmap")),
            }
        }

        /// The rest of a `[size, hashes, bitmap]` whose array header is read.
        fn filter(&mut self, len: usize) -> Result<BloomFit, DecodeError> {
            if len != 3 {
                return Err(DecodeError("a filter is three values"));
            }
            let size = self.uint()?;
            let hashes = self.uint()?;
            let bitmap = self.bytes()?;
            BloomFit::load(size, hashes, bitmap)
        }
    }

    /// `BloomFilterSerializer.load`'s `MessagePack.unpack`: an array of
    /// filters, or (`value.first` not an array) a single one.
    pub(super) fn decode_filters(bytes: &[u8]) -> Result<Vec<BloomFit>, DecodeError> {
        let mut reader = Reader { bytes };
        let Value::Array(len) = reader.next()? else {
            return Err(DecodeError("expected an array"));
        };
        let mut rest = Reader {
            bytes: reader.bytes,
        };
        let filters = match rest.next() {
            Ok(Value::Array(first)) => {
                let mut filters = Vec::with_capacity(len);
                filters.push(rest.filter(first)?);
                for _ in 1..len {
                    let Value::Array(inner) = rest.next()? else {
                        return Err(DecodeError("expected a filter"));
                    };
                    filters.push(rest.filter(inner)?);
                }
                filters
            }
            Ok(_) => vec![reader.filter(len)?],
            Err(_) if len == 0 => Vec::new(),
            Err(error) => return Err(error),
        };
        Ok(filters)
    }
}

/// The key of the hosts a Mastodon process queued for filter `id`
/// (`account_reach:<id>:to_add`), under the instance's prefix.
fn queue_key(state: &AppState, id: i64) -> String {
    state.redis_keys.key(format!("account_reach:{id}:to_add"))
}

/// `Account#prepare_reach_filter`: a new local account gets an empty filter
/// when actor fetches must be signed, so that every server that learns of it
/// from then on is recorded. The instance actor gets none.
pub async fn create_for(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    account_id: i64,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO account_reach_filters (account_id, salt, saturated, created_at, updated_at)
         VALUES ($1, $2, false, now(), now())
         ON CONFLICT (account_id) DO NOTHING",
    )
    .bind(account_id)
    .bind(ReachFilter::new().salt)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// `AccountReachFilter.record_reach_for`, on each fetch of a local actor:
/// while actor fetches need not be signed, the account's filter is deleted;
/// while they must be, the host of `inbox_url`, the signer's preferred
/// inbox, is added to it, if it has one that is not saturated.
///
/// Returns `false` when the filter was there as the fetch began and gone
/// once it could be written to: the account's deletion took it to choose
/// where its `Delete` goes, so the actor should not be served to a server
/// that `Delete` may miss.
pub async fn record_reach_for(
    state: &AppState,
    account_id: i64,
    inbox_url: Option<&str>,
) -> Result<bool> {
    if !crate::settings::actors_require_signature(state) {
        sqlx::query("DELETE FROM account_reach_filters WHERE account_id = $1")
            .bind(account_id)
            .execute(&state.db)
            .await?;
        return Ok(true);
    }
    let Some(host) = inbox_url.filter(|url| !url.is_empty()).and_then(host_of) else {
        return Ok(true);
    };
    // Most fetches come from servers the filter already holds: read it
    // without a lock first.
    let row: Option<(String, Option<Vec<u8>>)> = sqlx::query_as(
        "SELECT salt, bloom_filter FROM account_reach_filters
         WHERE account_id = $1 AND NOT saturated",
    )
    .bind(account_id)
    .fetch_optional(&state.db)
    .await?;
    let Some((salt, bytes)) = row else {
        return Ok(true);
    };
    match ReachFilter::load(salt, false, bytes.as_deref()) {
        Ok(filter) if filter.include(&host) => return Ok(true),
        Ok(_) => {}
        Err(error) => {
            tracing::warn!(account_id, %error, "unreadable account reach filter");
            return Ok(true);
        }
    }
    let mut tx = state.db.begin().await?;
    let row: Option<(i64, String, bool, Option<Vec<u8>>)> = sqlx::query_as(
        "SELECT id, salt, saturated, bloom_filter FROM account_reach_filters
         WHERE account_id = $1 FOR UPDATE",
    )
    .bind(account_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((id, salt, saturated, bytes)) = row else {
        return Ok(false);
    };
    let Ok(mut filter) = ReachFilter::load(salt, saturated, bytes.as_deref()) else {
        return Ok(true);
    };
    if filter.include(&host) {
        return Ok(true);
    }
    filter.add([host.as_str()]);
    save(&mut tx, id, &filter).await?;
    tx.commit().await?;
    Ok(true)
}

async fn save(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    id: i64,
    filter: &ReachFilter,
) -> Result<()> {
    sqlx::query(
        "UPDATE account_reach_filters
         SET bloom_filter = $2, saturated = $3, updated_at = now()
         WHERE id = $1",
    )
    .bind(id)
    .bind(filter.dump())
    .bind(filter.saturated)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// The account's filter, locked, with what a Mastodon process queued for it
/// folded in (`process_queued_additions_with_lock!`). `None` when the
/// account has none, or one that cannot be read, which reaches everywhere.
async fn load_locked(
    state: &AppState,
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    account_id: i64,
) -> Result<Option<(i64, ReachFilter, Vec<String>)>> {
    let row: Option<(i64, String, bool, Option<Vec<u8>>)> = sqlx::query_as(
        "SELECT id, salt, saturated, bloom_filter FROM account_reach_filters
         WHERE account_id = $1 FOR UPDATE",
    )
    .bind(account_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((id, salt, saturated, bytes)) = row else {
        return Ok(None);
    };
    let mut filter = match ReachFilter::load(salt, saturated, bytes.as_deref()) {
        Ok(filter) => filter,
        Err(error) => {
            tracing::warn!(account_id, %error, "unreadable account reach filter; reaching everywhere");
            return Ok(None);
        }
    };
    let mut redis = state.redis_coordination.clone();
    let queued: Vec<String> = redis::cmd("SMEMBERS")
        .arg(queue_key(state, id))
        .query_async(&mut redis)
        .await?;
    filter.add(queued.iter().map(String::as_str));
    Ok(Some((id, filter, queued)))
}

/// Forget the hosts [`load_locked`] folded in, once they are written.
async fn unqueue(state: &AppState, id: i64, queued: &[String]) -> Result<()> {
    if queued.is_empty() {
        return Ok(());
    }
    let mut redis = state.redis_coordination.clone();
    let () = redis::cmd("SREM")
        .arg(queue_key(state, id))
        .arg(queued)
        .query_async(&mut redis)
        .await?;
    Ok(())
}

/// `reach_filter.filter_inboxes(inboxes)` where the account has a filter,
/// as `SelfDestructScheduler` narrows an account's `Delete`: the inboxes
/// the filter may reach, the queued hosts saved into it first. An account
/// with no filter reaches them all.
pub async fn filter_inboxes(
    state: &AppState,
    account_id: i64,
    inboxes: Vec<String>,
) -> Result<Vec<String>> {
    let mut tx = state.db.begin().await?;
    let Some((id, filter, queued)) = load_locked(state, &mut tx, account_id).await? else {
        return Ok(inboxes);
    };
    if !queued.is_empty() {
        save(&mut tx, id, &filter).await?;
    }
    tx.commit().await?;
    unqueue(state, id, &queued).await?;
    Ok(filter.filter_inboxes(inboxes))
}

/// `DeleteAccountService`'s `low_priority_delivery_inboxes` and its
/// `reach_filter&.destroy`: the account's filter is taken, queued hosts and
/// all, and deleted, so that no fetch is recorded into it once its
/// `Delete`'s inboxes are chosen. `None` when it had none, and its
/// `Delete` goes everywhere.
pub async fn take(state: &AppState, account_id: i64) -> Result<Option<ReachFilter>> {
    let mut tx = state.db.begin().await?;
    let loaded = load_locked(state, &mut tx, account_id).await?;
    destroy_in(&mut tx, account_id).await?;
    tx.commit().await?;
    let Some((id, filter, queued)) = loaded else {
        return Ok(None);
    };
    unqueue(state, id, &queued).await?;
    Ok(Some(filter))
}

/// `reach_filter&.destroy`.
pub async fn destroy(state: &AppState, account_id: i64) -> Result<()> {
    let mut tx = state.db.begin().await?;
    destroy_in(&mut tx, account_id).await?;
    tx.commit().await?;
    Ok(())
}

async fn destroy_in(tx: &mut sqlx::Transaction<'_, sqlx::Postgres>, account_id: i64) -> Result<()> {
    sqlx::query("DELETE FROM account_reach_filters WHERE account_id = $1")
        .bind(account_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// What eunha recorded before it kept Mastodon's filters: the exact set of
/// hosts in `eunha.account_reach`, which migration 047 drops. `eunha
/// migrate` runs this before that migration, and each history that would
/// still have narrowed a deletion — one that is not empty, was not given up
/// on (`NULL`, after an unsigned fetch or past 4,096 hosts) and is not of an
/// account being deleted — becomes the account's filter, unless it has one.
/// Only while actor fetches must be signed (`actors_require_signature`), as
/// eunha narrowed only then; otherwise the account's deletion goes
/// everywhere, as it did. Once the table is gone this does nothing.
pub async fn convert_legacy(db: &sqlx::PgPool, actors_require_signature: bool) -> Result<usize> {
    let exists: bool = sqlx::query_scalar("SELECT to_regclass('eunha.account_reach') IS NOT NULL")
        .fetch_one(db)
        .await?;
    if !exists || !actors_require_signature {
        return Ok(0);
    }
    let mut tx = db.begin().await?;
    let histories: Vec<(i64, Vec<String>)> = sqlx::query_as(
        "SELECT r.account_id, r.inbox_hosts FROM eunha.account_reach r
         JOIN public.accounts a ON a.id = r.account_id
         WHERE a.domain IS NULL AND NOT r.closed
           AND r.inbox_hosts IS NOT NULL AND cardinality(r.inbox_hosts) > 0",
    )
    .fetch_all(&mut *tx)
    .await?;
    let mut converted = 0;
    for (account_id, hosts) in histories {
        let hosts: Vec<String> = hosts
            .iter()
            .filter_map(|host| ojak::origin::normalize_host(host, ojak::origin::Port::Drop))
            .collect();
        let mut filter = ReachFilter::new();
        filter.add(hosts.iter().map(String::as_str));
        let inserted = sqlx::query(
            "INSERT INTO public.account_reach_filters
               (account_id, salt, bloom_filter, saturated, created_at, updated_at)
             VALUES ($1, $2, $3, $4, now(), now())
             ON CONFLICT (account_id) DO NOTHING",
        )
        .bind(account_id)
        .bind(&filter.salt)
        .bind(filter.dump())
        .bind(filter.saturated)
        .execute(&mut *tx)
        .await?;
        converted += usize::try_from(inserted.rows_affected()).unwrap_or(0);
    }
    tx.commit().await?;
    Ok(converted)
}

#[cfg(test)]
mod tests {
    use crate::accounts::reach_filter::*;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    fn unhex(text: &str) -> Vec<u8> {
        (0..text.len())
            .step_by(2)
            .map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap())
            .collect()
    }

    /// The bitmaps `bloom_fit`'s own tests (1.2.0, `test/bloom_fit_test.rb`
    /// and `test/c_bloom_filter_test.rb`) expect of its native filter.
    #[test]
    fn sets_the_bits_bloom_fit_sets() {
        let bits = |size, hashes, keys: &[&[u8]]| {
            let mut filter = BloomFit::new(size, hashes);
            for key in keys {
                filter.add(key);
            }
            hex(filter.bitmap())
        };
        assert_eq!(bits(16, 4, &[]), "000000");
        assert_eq!(bits(16, 4, &[b"something"]), "288200");
        assert_eq!(bits(20, 4, &[b"wow"]), "04140000");
        // `to_hex` "1441".
        assert_eq!(bits(16, 4, &[b"cool"]), "144100");
        // `to_binary` "1001011001101001", most significant bit first.
        assert_eq!(bits(16, 4, &[b"cool", b"cat"]), "966900");
        // Bytes past 0x7f hash as unsigned.
        assert_eq!(bits(20, 4, &[b"\xff"]), "00050500");
        let mut filter = BloomFit::new(100, 4);
        filter.add(b"foo");
        assert_eq!(filter.set_bits(), 4);
        assert!(filter.include(b"foo"));
    }

    /// `BloomFit.new(capacity:, false_positive_rate:)` sizes as the gem's
    /// tests expect, and as Mastodon's capacities come out.
    #[test]
    fn sizes_filters_as_bloom_fit_does() {
        let sized = |capacity, rate| {
            let filter = BloomFit::with_capacity(capacity, rate);
            (filter.size(), filter.hashes())
        };
        assert_eq!(sized(100, 0.001), (1438, 10));
        assert_eq!(sized(10_000, 0.0001), (191_702, 14));
        let mastodon: Vec<_> = BLOOM_FILTER_TARGET_CAPACITIES
            .iter()
            .map(|&capacity| sized(capacity, TARGET_FALSE_POSITIVE_RATE))
            .collect();
        assert_eq!(
            mastodon,
            [
                (959, 14),
                (1918, 14),
                (6710, 14),
                (19171, 14),
                (28756, 14),
                (95851, 14)
            ]
        );
    }

    /// `bf_load` clears the bits past the size.
    #[test]
    fn loading_clears_the_padding() {
        let filter = BloomFit::load(20, 4, &[0, 0, 0xf0, 0xff]).unwrap();
        assert_eq!(filter.set_bits(), 0);
        assert!(BloomFit::load(20, 4, &[0, 0, 0]).is_err());
        assert!(BloomFit::load(20, 257, &[0, 0, 0, 0]).is_err());
    }

    /// A filter salted `test` holding `mastodon.social` and
    /// `mastodon.online`, as Mastodon stores it: the bits are those the
    /// gem's `djb2`, salts and `bucket_set` set (computed with that C code),
    /// in `[[959, 14, <121 bytes>]]` as the `msgpack` gem packs an
    /// `ASCII-8BIT` string, `bin 8`.
    const MASTODON_SOCIAL_AND_ONLINE: &str = "04002800a00000000000000000000800000000000000000001000000100001001000a00000010040080000008000100000000000000000000400000020000020000000008000000000000000000000000000000000000002000000000000020000000000000000000040000000000000040000000020000000";

    fn stored() -> Vec<u8> {
        let mut bytes = vec![0x91, 0x93, 0xcd, 0x03, 0xbf, 0x0e, 0xc4, 121];
        bytes.extend(unhex(MASTODON_SOCIAL_AND_ONLINE));
        bytes
    }

    #[test]
    fn writes_filters_as_mastodon_does() {
        let mut filter = ReachFilter {
            salt: "test".into(),
            saturated: false,
            filters: vec![],
        };
        assert_eq!(filter.dump(), None);
        filter.add(["mastodon.social", "mastodon.online"]);
        assert_eq!(filter.dump(), Some(stored()));
    }

    #[test]
    fn reads_filters_mastodon_wrote() {
        let filter = ReachFilter::load("test".into(), false, Some(&stored())).unwrap();
        assert_eq!(filter.filters.len(), 1);
        assert!(filter.include("mastodon.social"));
        assert!(filter.include("mastodon.online"));
        assert!(!filter.include("example.com"));
        // Another salt sets other bits.
        let other = ReachFilter::load("tset".into(), false, Some(&stored())).unwrap();
        assert!(!other.include("mastodon.social"));

        // A lone filter, as an earlier version stored it.
        let lone = &stored()[1..];
        let filter = ReachFilter::load("test".into(), false, Some(lone)).unwrap();
        assert!(filter.include("mastodon.online"));

        // A bitmap written as a `str`, and sizes written wider than needed.
        let mut wide = vec![0x91, 0x93, 0xce, 0, 0, 0x03, 0xbf, 0xcc, 0x0e, 0xd9, 121];
        wide.extend(unhex(MASTODON_SOCIAL_AND_ONLINE));
        let filter = ReachFilter::load("test".into(), false, Some(&wide)).unwrap();
        assert!(filter.include("mastodon.social"));

        assert!(ReachFilter::load("test".into(), false, Some(&[0x91, 0x93, 0x10])).is_err());
        assert!(ReachFilter::load("test".into(), false, Some(&[0xc0])).is_err());
        assert_eq!(
            ReachFilter::load("test".into(), false, Some(&[0x90]))
                .unwrap()
                .filters,
            []
        );
    }

    /// `spec/models/account_reach_filter_spec.rb`, `#add` and `#include?`.
    #[test]
    fn adds_as_mastodon_does() {
        let new = || ReachFilter {
            salt: "test".into(),
            saturated: false,
            filters: vec![],
        };
        let mut filter = new();
        filter.add(["mastodon.social"]);
        assert!(filter.include("mastodon.social"));
        assert!(!filter.include("mastodon.online"));
        let filter = ReachFilter::load("test".into(), false, filter.dump().as_deref()).unwrap();
        assert!(filter.include("mastodon.social"));
        assert!(!filter.include("mastodon.online"));

        // A saturated filter stays so, and holds everything.
        let mut saturated = ReachFilter {
            saturated: true,
            ..new()
        };
        saturated.add(["mastodon.social"]);
        assert!(saturated.saturated && saturated.filters.is_empty());
        assert!(saturated.include("joinmastodon.org"));

        // Upgrading to the next size keeps what the first held.
        let mut filter = new();
        filter.add_with(&[3, 10_000], ["mastodon.social"]);
        filter.add_with(
            &[3, 10_000],
            ["mastodon.online", "example.com", "joinmastodon.org"],
        );
        assert_eq!(filter.filters.len(), 2);
        let held: Vec<_> = [
            "mastodon.social",
            "mastodon.online",
            "example.com",
            "joinmastodon.org",
            "evil.com",
            "unknown.com",
        ]
        .into_iter()
        .filter(|host| filter.include(host))
        .collect();
        assert_eq!(
            held,
            [
                "mastodon.social",
                "mastodon.online",
                "example.com",
                "joinmastodon.org"
            ]
        );

        // Near saturation: the last size, with false positives at its rate.
        let many: Vec<String> = (0..50)
            .map(|i| format!("https://test{i}.example.com"))
            .collect();
        let mut filter = new();
        filter.add_with(&[2, 10], ["mastodon.social"]);
        filter.add_with(&[2, 10], many[..30].iter().map(String::as_str));
        assert_eq!(filter.filters.len(), 2);
        assert!(!filter.saturated);
        assert!(many[..30].iter().all(|host| filter.include(host)));
        let false_positives = many[30..]
            .iter()
            .filter(|host| filter.include(host))
            .count();
        assert!((3..8).contains(&false_positives), "{false_positives}");

        // Past the last size, saturated.
        let mut filter = new();
        filter.add_with(&[2, 5], ["mastodon.social"]);
        filter.add_with(&[2, 5], many.iter().map(String::as_str));
        assert!(filter.saturated);
        assert_eq!(filter.dump(), None);
    }

    /// `#filter_inboxes`.
    #[test]
    fn filters_inboxes_as_mastodon_does() {
        let inboxes = || {
            vec![
                "https://example.com/inbox".to_owned(),
                "https://Mastodon.Social./inbox".to_owned(),
                "https://mastodon.online/inbox".to_owned(),
            ]
        };
        let mut filter = ReachFilter {
            salt: "test".into(),
            saturated: false,
            filters: vec![],
        };
        assert!(filter.filter_inboxes(inboxes()).is_empty());
        filter.add(["mastodon.social"]);
        assert_eq!(
            filter.filter_inboxes(inboxes()),
            ["https://Mastodon.Social./inbox"]
        );
        filter.saturated = true;
        assert_eq!(filter.filter_inboxes(inboxes()), inboxes());
    }

    #[test]
    fn hosts_are_normalized_as_addressable_does() {
        assert_eq!(
            host_of("https://Mastodon.Social.:8443/inbox").as_deref(),
            Some("mastodon.social")
        );
        assert_eq!(
            host_of("https://bücher.example/inbox").as_deref(),
            Some("xn--bcher-kva.example")
        );
        assert_eq!(host_of("not a url"), None);
    }

    #[test]
    fn salts_are_four_letters_or_digits() {
        let salt = ReachFilter::new().salt;
        assert_eq!(salt.len(), 4);
        assert!(salt.chars().all(|c| c.is_ascii_alphanumeric()));
    }
}

/**
 * Strict Indian city/state lookup & normalization.
 * Never guesses a race city from the organizer's mailing/office address.
 */

const CITY_ENTRIES = [
  { canonical: 'Bengaluru', state: 'Karnataka', aliases: ['bengaluru', 'bangalore'] },
  { canonical: 'Mumbai', state: 'Maharashtra', aliases: ['mumbai', 'bombay'] },
  { canonical: 'Navi Mumbai', state: 'Maharashtra', aliases: ['navi mumbai'] },
  { canonical: 'Pune', state: 'Maharashtra', aliases: ['pune'] },
  { canonical: 'Nagpur', state: 'Maharashtra', aliases: ['nagpur'] },
  { canonical: 'Nashik', state: 'Maharashtra', aliases: ['nashik'] },
  { canonical: 'Thane', state: 'Maharashtra', aliases: ['thane'] },
  { canonical: 'New Delhi', state: 'Delhi', aliases: ['new delhi'] },
  { canonical: 'Delhi', state: 'Delhi', aliases: ['delhi'] },
  { canonical: 'Gurugram', state: 'Haryana', aliases: ['gurugram', 'gurgaon'] },
  { canonical: 'Noida', state: 'Uttar Pradesh', aliases: ['noida'] },
  { canonical: 'Faridabad', state: 'Haryana', aliases: ['faridabad'] },
  { canonical: 'Chandigarh', state: 'Chandigarh', aliases: ['chandigarh'] },
  { canonical: 'Kolkata', state: 'West Bengal', aliases: ['kolkata', 'calcutta'] },
  { canonical: 'Durgapur', state: 'West Bengal', aliases: ['durgapur'] },
  { canonical: 'Siliguri', state: 'West Bengal', aliases: ['siliguri'] },
  { canonical: 'Darjeeling', state: 'West Bengal', aliases: ['darjeeling'] },
  { canonical: 'Chennai', state: 'Tamil Nadu', aliases: ['chennai', 'madras'] },
  { canonical: 'Coimbatore', state: 'Tamil Nadu', aliases: ['coimbatore'] },
  { canonical: 'Madurai', state: 'Tamil Nadu', aliases: ['madurai'] },
  { canonical: 'Ooty', state: 'Tamil Nadu', aliases: ['ooty', 'udhagamandalam'] },
  { canonical: 'Hyderabad', state: 'Telangana', aliases: ['hyderabad'] },
  { canonical: 'Ahmedabad', state: 'Gujarat', aliases: ['ahmedabad', 'amdavad'] },
  { canonical: 'Vadodara', state: 'Gujarat', aliases: ['vadodara', 'baroda'] },
  { canonical: 'Surat', state: 'Gujarat', aliases: ['surat'] },
  { canonical: 'Rajkot', state: 'Gujarat', aliases: ['rajkot'] },
  { canonical: 'Gandhinagar', state: 'Gujarat', aliases: ['gandhinagar'] },
  { canonical: 'Jaipur', state: 'Rajasthan', aliases: ['jaipur'] },
  { canonical: 'Udaipur', state: 'Rajasthan', aliases: ['udaipur'] },
  { canonical: 'Jodhpur', state: 'Rajasthan', aliases: ['jodhpur'] },
  { canonical: 'Mount Abu', state: 'Rajasthan', aliases: ['mount abu', 'abu'] },
  { canonical: 'Indore', state: 'Madhya Pradesh', aliases: ['indore'] },
  { canonical: 'Bhopal', state: 'Madhya Pradesh', aliases: ['bhopal'] },
  { canonical: 'Gwalior', state: 'Madhya Pradesh', aliases: ['gwalior'] },
  { canonical: 'Jabalpur', state: 'Madhya Pradesh', aliases: ['jabalpur'] },
  { canonical: 'Bodhgaya', state: 'Bihar', aliases: ['bodhgaya', 'bodh gaya'] },
  { canonical: 'Patna', state: 'Bihar', aliases: ['patna'] },
  { canonical: 'Ranchi', state: 'Jharkhand', aliases: ['ranchi'] },
  { canonical: 'Jamshedpur', state: 'Jharkhand', aliases: ['jamshedpur'] },
  { canonical: 'Bhubaneswar', state: 'Odisha', aliases: ['bhubaneswar'] },
  { canonical: 'Cuttack', state: 'Odisha', aliases: ['cuttack'] },
  { canonical: 'Puri', state: 'Odisha', aliases: ['puri'] },
  { canonical: 'Lucknow', state: 'Uttar Pradesh', aliases: ['lucknow'] },
  { canonical: 'Agra', state: 'Uttar Pradesh', aliases: ['agra'] },
  { canonical: 'Varanasi', state: 'Uttar Pradesh', aliases: ['varanasi'] },
  { canonical: 'Dehradun', state: 'Uttarakhand', aliases: ['dehradun', 'dehrahun'] },
  { canonical: 'Rishikesh', state: 'Uttarakhand', aliases: ['rishikesh'] },
  { canonical: 'Nainital', state: 'Uttarakhand', aliases: ['nainital'] },
  { canonical: 'Shimla', state: 'Himachal Pradesh', aliases: ['shimla'] },
  { canonical: 'Dharamshala', state: 'Himachal Pradesh', aliases: ['dharamshala'] },
  { canonical: 'Manali', state: 'Himachal Pradesh', aliases: ['manali'] },
  { canonical: 'Leh', state: 'Ladakh', aliases: ['leh', 'ladakh'] },
  { canonical: 'Srinagar', state: 'Jammu and Kashmir', aliases: ['srinagar'] },
  { canonical: 'Jammu', state: 'Jammu and Kashmir', aliases: ['jammu'] },
  { canonical: 'Amritsar', state: 'Punjab', aliases: ['amritsar'] },
  { canonical: 'Ludhiana', state: 'Punjab', aliases: ['ludhiana'] },
  { canonical: 'Guwahati', state: 'Assam', aliases: ['guwahati'] },
  { canonical: 'Shillong', state: 'Meghalaya', aliases: ['shillong'] },
  { canonical: 'Gangtok', state: 'Sikkim', aliases: ['gangtok'] },
  { canonical: 'Thiruvananthapuram', state: 'Kerala', aliases: ['thiruvananthapuram', 'trivandrum'] },
  { canonical: 'Kozhikode', state: 'Kerala', aliases: ['kozhikode', 'calicut'] },
  { canonical: 'Kochi', state: 'Kerala', aliases: ['kochi', 'cochin'] },
  { canonical: 'Mysuru', state: 'Karnataka', aliases: ['mysuru', 'mysore'] },
  { canonical: 'Mangaluru', state: 'Karnataka', aliases: ['mangaluru', 'mangalore'] },
  { canonical: 'Visakhapatnam', state: 'Andhra Pradesh', aliases: ['visakhapatnam', 'vizag'] },
  { canonical: 'Vijayawada', state: 'Andhra Pradesh', aliases: ['vijayawada'] },
  { canonical: 'Tirupati', state: 'Andhra Pradesh', aliases: ['tirupati'] },
  { canonical: 'Panaji', state: 'Goa', aliases: ['panaji', 'panjim'] },
  { canonical: 'Raipur', state: 'Chhattisgarh', aliases: ['raipur'] },
  { canonical: 'Puducherry', state: 'Puducherry', aliases: ['puducherry', 'pondicherry'] },
];

const STATE_NORMALIZATIONS = [
  ['tamilnadu', 'Tamil Nadu'],
  ['tamil nadu', 'Tamil Nadu'],
  ['kerala', 'Kerala'],
  ['keralam', 'Kerala'],
  ['karnataka', 'Karnataka'],
  ['maharashtra', 'Maharashtra'],
  ['gujarat', 'Gujarat'],
  ['rajasthan', 'Rajasthan'],
  ['west bengal', 'West Bengal'],
  ['madhya pradesh', 'Madhya Pradesh'],
  ['uttar pradesh', 'Uttar Pradesh'],
  ['uttarakhand', 'Uttarakhand'],
  ['telangana', 'Telangana'],
  ['andhra pradesh', 'Andhra Pradesh'],
  ['delhi', 'Delhi'],
  ['haryana', 'Haryana'],
  ['punjab', 'Punjab'],
  ['bihar', 'Bihar'],
  ['jharkhand', 'Jharkhand'],
  ['odisha', 'Odisha'],
  ['assam', 'Assam'],
  ['goa', 'Goa'],
  ['himachal pradesh', 'Himachal Pradesh'],
  ['jammu and kashmir', 'Jammu and Kashmir'],
  ['ladakh', 'Ladakh'],
  ['chhattisgarh', 'Chhattisgarh'],
  ['chandigarh', 'Chandigarh'],
  ['puducherry', 'Puducherry'],
  ['meghalaya', 'Meghalaya'],
  ['sikkim', 'Sikkim'],
  ['tripura', 'Tripura'],
  ['manipur', 'Manipur'],
  ['nagaland', 'Nagaland'],
  ['mizoram', 'Mizoram'],
  ['arunachal pradesh', 'Arunachal Pradesh'],
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeStateName(rawState) {
  const cleaned = String(rawState || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const low = cleaned.toLowerCase();
  for (const [needle, canonical] of STATE_NORMALIZATIONS) {
    if (low === needle) return canonical;
  }
  return cleaned;
}

/**
 * Matches a known Indian city inside text (preferring longer aliases like "new delhi" before "delhi").
 */
export function matchIndianCity(text) {
  const input = String(text || '').toLowerCase();
  if (!input) return null;

  let best = null;
  for (const entry of CITY_ENTRIES) {
    for (const alias of entry.aliases) {
      const re = new RegExp(`(^|[^a-z])${escapeRegExp(alias)}([^a-z]|$)`, 'i');
      if (re.test(input)) {
        if (!best || alias.length > best.aliasLen) {
          best = { city: entry.canonical, state: entry.state, aliasLen: alias.length };
        }
      }
    }
  }
  return best ? { city: best.city, state: best.state } : null;
}

/**
 * Resolves city & state strictly from event location text and/or event title.
 * Never uses mailing/office addresses.
 */
export function resolveIndianLocation({ location = '', title = '', stateHint = '' } = {}) {
  const cleanLoc = String(location || '')
    .replace(/\b\d{6}\b/g, ' ')
    .replace(/\b\d{3}\s+\d{3}\b/g, ' ')
    .replace(/\bindia\b/gi, ' ')
    .replace(/[,·]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const fromLoc = matchIndianCity(cleanLoc);
  const fromTitle = matchIndianCity(title);

  // Explicit LOCATION city takes precedence over title; title fills missing LOCATION
  const chosen = fromLoc || fromTitle;
  const normalizedHint = normalizeStateName(stateHint);

  if (chosen) {
    return {
      city: chosen.city,
      state: normalizedHint || chosen.state,
    };
  }

  return {
    city: 'India',
    state: normalizedHint || '',
  };
}

/**
 * Checks whether a structured country value represents India.
 */
export function isIndiaCountryValue(country, { allowEmpty = false } = {}) {
  const val = String(country || '').trim().toUpperCase();
  if (!val) return allowEmpty;
  return val === 'IN' || val === 'IND' || val === 'INDIA';
}

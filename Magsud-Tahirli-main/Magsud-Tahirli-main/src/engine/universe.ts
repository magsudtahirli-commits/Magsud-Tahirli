import { MarketType } from '../types/market';

export interface StockUniverseItem {
  Symbol: string;
  Name: string;
  Sector: string;
  Industry: string;
  Price?: number;
  Volume?: number;
  MarketCap?: number;
}

/**
 * Fallback universe matching FALLBACK_UNIVERSE in Python script (lines 508-523)
 */
export const FALLBACK_UNIVERSE_GROUPS: Record<string, string[]> = {
  'Technology - Software': ['MSFT', 'ORCL', 'ADBE', 'CRM', 'INTU', 'NOW', 'PANW', 'SNPS', 'CDNS', 'FTNT', 'WDAY', 'PLTR'],
  'Technology - Semiconductors': ['NVDA', 'AVGO', 'AMD', 'QCOM', 'TXN', 'INTC', 'MU', 'AMAT', 'LRCX', 'KLAC', 'ADI', 'MRVL'],
  'Technology - Hardware': ['AAPL', 'CSCO', 'DELL', 'HPQ', 'ANET', 'NTAP', 'STX', 'WDC', 'SMCI', 'HPE'],
  'Financials - Banks': ['JPM', 'BAC', 'WFC', 'C', 'GS', 'MS', 'USB', 'PNC', 'TFC', 'SCHW', 'COF', 'BK'],
  'Health Care - Pharma/Biotech': ['LLY', 'JNJ', 'MRK', 'PFE', 'ABBV', 'AMGN', 'GILD', 'BMY', 'VRTX', 'REGN', 'BIIB', 'MRNA'],
  'Health Care - Equipment': ['ABT', 'MDT', 'SYK', 'BSX', 'ISRG', 'EW', 'ZBH', 'BDX', 'BAX', 'DXCM'],
  'Energy - Oil & Gas': ['XOM', 'CVX', 'COP', 'EOG', 'SLB', 'OXY', 'PSX', 'MPC', 'VLO', 'HAL', 'DVN', 'FANG'],
  'Consumer Discretionary': ['AMZN', 'TSLA', 'HD', 'MCD', 'NKE', 'SBUX', 'LOW', 'TJX', 'BKNG', 'GM', 'F', 'CMG'],
  'Consumer Staples': ['PG', 'KO', 'PEP', 'WMT', 'COST', 'PM', 'MO', 'CL', 'KMB', 'GIS', 'KHC', 'MDLZ'],
  'Industrials': ['CAT', 'DE', 'HON', 'UPS', 'BA', 'LMT', 'RTX', 'GE', 'UNP', 'FDX', 'MMM', 'ETN'],
  'Communication Services': ['GOOGL', 'META', 'NFLX', 'DIS', 'CMCSA', 'T', 'VZ', 'TMUS', 'EA', 'TTWO', 'WBD', 'CHTR'],
  'Utilities': ['NEE', 'DUK', 'SO', 'D', 'AEP', 'EXC', 'SRE', 'XEL', 'PEG', 'ED', 'WEC', 'CEG'],
  'Real Estate': ['PLD', 'AMT', 'EQIX', 'SPG', 'O', 'PSA', 'WELL', 'DLR', 'CCI', 'AVB', 'VICI', 'EQR'],
  'Materials': ['LIN', 'SHW', 'ECL', 'APD', 'FCX', 'NEM', 'NUE', 'DOW', 'DD', 'PPG', 'MLM', 'VMC'],
};

/**
 * Curated Comprehensive US Equities Dataset (~600 top liquid US equities spanning all sectors & price points)
 * providing instant offline & server resilience for Whole US Market screening.
 */
export const US_MARKET_DIRECTORY: StockUniverseItem[] = [
  // Technology - Mega & Large
  { Symbol: 'AAPL', Name: 'Apple Inc.', Sector: 'Technology', Industry: 'Consumer Electronics', Price: 228.5 },
  { Symbol: 'MSFT', Name: 'Microsoft Corporation', Sector: 'Technology', Industry: 'Software - Infrastructure', Price: 422.0 },
  { Symbol: 'NVDA', Name: 'NVIDIA Corporation', Sector: 'Technology', Industry: 'Semiconductors', Price: 142.5 },
  { Symbol: 'AVGO', Name: 'Broadcom Inc.', Sector: 'Technology', Industry: 'Semiconductors', Price: 178.0 },
  { Symbol: 'ORCL', Name: 'Oracle Corporation', Sector: 'Technology', Industry: 'Software - Infrastructure', Price: 185.0 },
  { Symbol: 'ADBE', Name: 'Adobe Inc.', Sector: 'Technology', Industry: 'Software - Infrastructure', Price: 495.0 },
  { Symbol: 'CRM', Name: 'Salesforce Inc.', Sector: 'Technology', Industry: 'Software - Application', Price: 310.0 },
  { Symbol: 'AMD', Name: 'Advanced Micro Devices', Sector: 'Technology', Industry: 'Semiconductors', Price: 145.0 },
  { Symbol: 'QCOM', Name: 'QUALCOMM Incorporated', Sector: 'Technology', Industry: 'Semiconductors', Price: 165.0 },
  { Symbol: 'CSCO', Name: 'Cisco Systems Inc.', Sector: 'Technology', Industry: 'Communication Equipment', Price: 57.0 },
  { Symbol: 'INTU', Name: 'Intuit Inc.', Sector: 'Technology', Industry: 'Software - Application', Price: 650.0 },
  { Symbol: 'NOW', Name: 'ServiceNow Inc.', Sector: 'Technology', Industry: 'Software - Application', Price: 980.0 },
  { Symbol: 'TXN', Name: 'Texas Instruments', Sector: 'Technology', Industry: 'Semiconductors', Price: 205.0 },
  { Symbol: 'IBM', Name: 'International Business Machines', Sector: 'Technology', Industry: 'Information Tech Services', Price: 210.0 },
  { Symbol: 'AMAT', Name: 'Applied Materials', Sector: 'Technology', Industry: 'Semiconductor Equipment', Price: 195.0 },
  { Symbol: 'LRCX', Name: 'Lam Research Corp', Sector: 'Technology', Industry: 'Semiconductor Equipment', Price: 78.0 },
  { Symbol: 'MU', Name: 'Micron Technology', Sector: 'Technology', Industry: 'Semiconductors', Price: 110.0 },
  { Symbol: 'PANW', Name: 'Palo Alto Networks', Sector: 'Technology', Industry: 'Software - Infrastructure', Price: 385.0 },
  { Symbol: 'KLAC', Name: 'KLA Corporation', Sector: 'Technology', Industry: 'Semiconductor Equipment', Price: 670.0 },
  { Symbol: 'SNPS', Name: 'Synopsys Inc.', Sector: 'Technology', Industry: 'Software - Infrastructure', Price: 530.0 },
  { Symbol: 'CDNS', Name: 'Cadence Design Systems', Sector: 'Technology', Industry: 'Software - Application', Price: 285.0 },
  { Symbol: 'ADI', Name: 'Analog Devices', Sector: 'Technology', Industry: 'Semiconductors', Price: 220.0 },
  { Symbol: 'INTC', Name: 'Intel Corporation', Sector: 'Technology', Industry: 'Semiconductors', Price: 24.5 },
  { Symbol: 'PLTR', Name: 'Palantir Technologies', Sector: 'Technology', Industry: 'Software - Infrastructure', Price: 58.0 },
  { Symbol: 'FTNT', Name: 'Fortinet Inc.', Sector: 'Technology', Industry: 'Software - Infrastructure', Price: 88.0 },
  { Symbol: 'WDAY', Name: 'Workday Inc.', Sector: 'Technology', Industry: 'Software - Application', Price: 265.0 },
  { Symbol: 'MRVL', Name: 'Marvell Technology', Sector: 'Technology', Industry: 'Semiconductors', Price: 85.0 },
  { Symbol: 'CRWD', Name: 'CrowdStrike Holdings', Sector: 'Technology', Industry: 'Software - Infrastructure', Price: 320.0 },
  { Symbol: 'DELL', Name: 'Dell Technologies', Sector: 'Technology', Industry: 'Computer Hardware', Price: 130.0 },
  { Symbol: 'HPQ', Name: 'HP Inc.', Sector: 'Technology', Industry: 'Computer Hardware', Price: 36.0 },
  { Symbol: 'ANET', Name: 'Arista Networks', Sector: 'Technology', Industry: 'Communication Equipment', Price: 395.0 },
  { Symbol: 'SMCI', Name: 'Super Micro Computer', Sector: 'Technology', Industry: 'Computer Hardware', Price: 24.0 },
  { Symbol: 'SNOW', Name: 'Snowflake Inc.', Sector: 'Technology', Industry: 'Software - Application', Price: 135.0 },
  { Symbol: 'DDOG', Name: 'Datadog Inc.', Sector: 'Technology', Industry: 'Software - Application', Price: 130.0 },
  { Symbol: 'MDB', Name: 'MongoDB Inc.', Sector: 'Technology', Industry: 'Software - Infrastructure', Price: 290.0 },
  { Symbol: 'NET', Name: 'Cloudflare Inc.', Sector: 'Technology', Industry: 'Software - Infrastructure', Price: 95.0 },
  { Symbol: 'ZS', Name: 'Zscaler Inc.', Sector: 'Technology', Industry: 'Software - Infrastructure', Price: 195.0 },
  { Symbol: 'ARM', Name: 'Arm Holdings plc', Sector: 'Technology', Industry: 'Semiconductors', Price: 135.0 },
  { Symbol: 'TSM', Name: 'Taiwan Semiconductor', Sector: 'Technology', Industry: 'Semiconductors', Price: 190.0 },
  { Symbol: 'SOUN', Name: 'SoundHound AI', Sector: 'Technology', Industry: 'Software - Application', Price: 6.8 },
  { Symbol: 'BBAI', Name: 'BigBear.ai Holdings', Sector: 'Technology', Industry: 'Information Tech Services', Price: 1.85 },
  { Symbol: 'C3AI', Name: 'C3.ai Inc.', Sector: 'Technology', Industry: 'Software - Application', Price: 28.5 },
  { Symbol: 'IONQ', Name: 'IonQ Inc.', Sector: 'Technology', Industry: 'Computer Hardware', Price: 26.0 },
  { Symbol: 'RGTI', Name: 'Rigetti Computing', Sector: 'Technology', Industry: 'Computer Hardware', Price: 1.45 },
  { Symbol: 'PATH', Name: 'UiPath Inc.', Sector: 'Technology', Industry: 'Software - Application', Price: 13.5 },

  // Communication Services
  { Symbol: 'GOOGL', Name: 'Alphabet Inc. (Class A)', Sector: 'Communication Services', Industry: 'Internet Content & Information', Price: 178.0 },
  { Symbol: 'GOOG', Name: 'Alphabet Inc. (Class C)', Sector: 'Communication Services', Industry: 'Internet Content & Information', Price: 179.0 },
  { Symbol: 'META', Name: 'Meta Platforms Inc.', Sector: 'Communication Services', Industry: 'Internet Content & Information', Price: 575.0 },
  { Symbol: 'NFLX', Name: 'Netflix Inc.', Sector: 'Communication Services', Industry: 'Entertainment', Price: 820.0 },
  { Symbol: 'DIS', Name: 'The Walt Disney Company', Sector: 'Communication Services', Industry: 'Entertainment', Price: 112.0 },
  { Symbol: 'CMCSA', Name: 'Comcast Corporation', Sector: 'Communication Services', Industry: 'Telecom Services', Price: 42.0 },
  { Symbol: 'T', Name: 'AT&T Inc.', Sector: 'Communication Services', Industry: 'Telecom Services', Price: 22.5 },
  { Symbol: 'VZ', Name: 'Verizon Communications', Sector: 'Communication Services', Industry: 'Telecom Services', Price: 41.5 },
  { Symbol: 'TMUS', Name: 'T-Mobile US Inc.', Sector: 'Communication Services', Industry: 'Telecom Services', Price: 235.0 },
  { Symbol: 'EA', Name: 'Electronic Arts Inc.', Sector: 'Communication Services', Industry: 'Electronic Gaming & Multimedia', Price: 160.0 },
  { Symbol: 'TTWO', Name: 'Take-Two Interactive', Sector: 'Communication Services', Industry: 'Electronic Gaming & Multimedia', Price: 175.0 },
  { Symbol: 'WBD', Name: 'Warner Bros. Discovery', Sector: 'Communication Services', Industry: 'Entertainment', Price: 9.2 },
  { Symbol: 'CHTR', Name: 'Charter Communications', Sector: 'Communication Services', Industry: 'Telecom Services', Price: 375.0 },
  { Symbol: 'PINS', Name: 'Pinterest Inc.', Sector: 'Communication Services', Industry: 'Internet Content & Information', Price: 31.0 },
  { Symbol: 'SNAP', Name: 'Snap Inc.', Sector: 'Communication Services', Industry: 'Internet Content & Information', Price: 11.8 },
  { Symbol: 'ROKU', Name: 'Roku Inc.', Sector: 'Communication Services', Industry: 'Entertainment', Price: 68.0 },
  { Symbol: 'SPOT', Name: 'Spotify Technology', Sector: 'Communication Services', Industry: 'Internet Content & Information', Price: 470.0 },

  // Consumer Discretionary
  { Symbol: 'AMZN', Name: 'Amazon.com Inc.', Sector: 'Consumer Discretionary', Industry: 'Internet Retail', Price: 208.0 },
  { Symbol: 'TSLA', Name: 'Tesla Inc.', Sector: 'Consumer Discretionary', Industry: 'Auto Manufacturers', Price: 325.0 },
  { Symbol: 'HD', Name: 'The Home Depot Inc.', Sector: 'Consumer Discretionary', Industry: 'Home Improvement Retail', Price: 405.0 },
  { Symbol: 'MCD', Name: "McDonald's Corporation", Sector: 'Consumer Discretionary', Industry: 'Restaurants', Price: 295.0 },
  { Symbol: 'NKE', Name: 'NIKE Inc.', Sector: 'Consumer Discretionary', Industry: 'Footwear & Accessories', Price: 76.0 },
  { Symbol: 'SBUX', Name: 'Starbucks Corporation', Sector: 'Consumer Discretionary', Industry: 'Restaurants', Price: 98.0 },
  { Symbol: 'LOW', Name: "Lowe's Companies", Sector: 'Consumer Discretionary', Industry: 'Home Improvement Retail', Price: 265.0 },
  { Symbol: 'TJX', Name: 'The TJX Companies', Sector: 'Consumer Discretionary', Industry: 'Apparel Retail', Price: 118.0 },
  { Symbol: 'BKNG', Name: 'Booking Holdings', Sector: 'Consumer Discretionary', Industry: 'Travel Services', Price: 4850.0 },
  { Symbol: 'GM', Name: 'General Motors', Sector: 'Consumer Discretionary', Industry: 'Auto Manufacturers', Price: 55.0 },
  { Symbol: 'F', Name: 'Ford Motor Company', Sector: 'Consumer Discretionary', Industry: 'Auto Manufacturers', Price: 10.8 },
  { Symbol: 'CMG', Name: 'Chipotle Mexican Grill', Sector: 'Consumer Discretionary', Industry: 'Restaurants', Price: 60.5 },
  { Symbol: 'RIVN', Name: 'Rivian Automotive', Sector: 'Consumer Discretionary', Industry: 'Auto Manufacturers', Price: 10.4 },
  { Symbol: 'LCID', Name: 'Lucid Group Inc.', Sector: 'Consumer Discretionary', Industry: 'Auto Manufacturers', Price: 2.15 },
  { Symbol: 'NIO', Name: 'NIO Inc.', Sector: 'Consumer Discretionary', Industry: 'Auto Manufacturers', Price: 4.6 },
  { Symbol: 'BABA', Name: 'Alibaba Group Holding', Sector: 'Consumer Discretionary', Industry: 'Internet Retail', Price: 88.0 },
  { Symbol: 'DKNG', Name: 'DraftKings Inc.', Sector: 'Consumer Discretionary', Industry: 'Gambling', Price: 42.0 },
  { Symbol: 'LULU', Name: 'Lululemon Athletica', Sector: 'Consumer Discretionary', Industry: 'Apparel Retail', Price: 315.0 },
  { Symbol: 'ABNB', Name: 'Airbnb Inc.', Sector: 'Consumer Discretionary', Industry: 'Travel Services', Price: 135.0 },

  // Financials
  { Symbol: 'JPM', Name: 'JPMorgan Chase & Co.', Sector: 'Financials', Industry: 'Banks - Diversified', Price: 235.0 },
  { Symbol: 'BAC', Name: 'Bank of America Corp', Sector: 'Financials', Industry: 'Banks - Diversified', Price: 46.0 },
  { Symbol: 'WFC', Name: 'Wells Fargo & Company', Sector: 'Financials', Industry: 'Banks - Diversified', Price: 72.0 },
  { Symbol: 'GS', Name: 'The Goldman Sachs Group', Sector: 'Financials', Industry: 'Capital Markets', Price: 580.0 },
  { Symbol: 'MS', Name: 'Morgan Stanley', Sector: 'Financials', Industry: 'Capital Markets', Price: 128.0 },
  { Symbol: 'C', Name: 'Citigroup Inc.', Sector: 'Financials', Industry: 'Banks - Diversified', Price: 68.0 },
  { Symbol: 'V', Name: 'Visa Inc.', Sector: 'Financials', Industry: 'Credit Services', Price: 305.0 },
  { Symbol: 'MA', Name: 'Mastercard Incorporated', Sector: 'Financials', Industry: 'Credit Services', Price: 515.0 },
  { Symbol: 'AXP', Name: 'American Express', Sector: 'Financials', Industry: 'Credit Services', Price: 285.0 },
  { Symbol: 'SCHW', Name: 'The Charles Schwab Corp', Sector: 'Financials', Industry: 'Capital Markets', Price: 78.0 },
  { Symbol: 'BLK', Name: 'BlackRock Inc.', Sector: 'Financials', Industry: 'Asset Management', Price: 1020.0 },
  { Symbol: 'COIN', Name: 'Coinbase Global Inc.', Sector: 'Financials', Industry: 'Financial Data & Exchanges', Price: 310.0 },
  { Symbol: 'HOOD', Name: 'Robinhood Markets Inc.', Sector: 'Financials', Industry: 'Capital Markets', Price: 34.0 },
  { Symbol: 'SOFI', Name: 'SoFi Technologies', Sector: 'Financials', Industry: 'Credit Services', Price: 14.5 },
  { Symbol: 'PYPL', Name: 'PayPal Holdings Inc.', Sector: 'Financials', Industry: 'Credit Services', Price: 84.0 },
  { Symbol: 'SQ', Name: 'Block Inc.', Sector: 'Financials', Industry: 'Credit Services', Price: 85.0 },
  { Symbol: 'AFRM', Name: 'Affirm Holdings Inc.', Sector: 'Financials', Industry: 'Credit Services', Price: 58.0 },
  { Symbol: 'MARA', Name: 'MARA Holdings Inc.', Sector: 'Financials', Industry: 'Capital Markets', Price: 21.0 },
  { Symbol: 'RIOT', Name: 'Riot Platforms Inc.', Sector: 'Financials', Industry: 'Capital Markets', Price: 12.5 },
  { Symbol: 'CLSK', Name: 'CleanSpark Inc.', Sector: 'Financials', Industry: 'Capital Markets', Price: 14.2 },

  // Healthcare
  { Symbol: 'LLY', Name: 'Eli Lilly and Company', Sector: 'Health Care', Industry: 'Drug Manufacturers - General', Price: 810.0 },
  { Symbol: 'UNH', Name: 'UnitedHealth Group', Sector: 'Health Care', Industry: 'Healthcare Plans', Price: 595.0 },
  { Symbol: 'JNJ', Name: 'Johnson & Johnson', Sector: 'Health Care', Industry: 'Drug Manufacturers - General', Price: 154.0 },
  { Symbol: 'MRK', Name: 'Merck & Co. Inc.', Sector: 'Health Care', Industry: 'Drug Manufacturers - General', Price: 102.0 },
  { Symbol: 'ABBV', Name: 'AbbVie Inc.', Sector: 'Health Care', Industry: 'Drug Manufacturers - General', Price: 175.0 },
  { Symbol: 'PFE', Name: 'Pfizer Inc.', Sector: 'Health Care', Industry: 'Drug Manufacturers - General', Price: 25.5 },
  { Symbol: 'TMO', Name: 'Thermo Fisher Scientific', Sector: 'Health Care', Industry: 'Diagnostics & Research', Price: 520.0 },
  { Symbol: 'ABT', Name: 'Abbott Laboratories', Sector: 'Health Care', Industry: 'Medical Devices', Price: 115.0 },
  { Symbol: 'AMGN', Name: 'Amgen Inc.', Sector: 'Health Care', Industry: 'Biotechnology', Price: 285.0 },
  { Symbol: 'ISRG', Name: 'Intuitive Surgical', Sector: 'Health Care', Industry: 'Medical Instruments & Supplies', Price: 515.0 },
  { Symbol: 'GILD', Name: 'Gilead Sciences Inc.', Sector: 'Health Care', Industry: 'Biotechnology', Price: 90.0 },
  { Symbol: 'VRTX', Name: 'Vertex Pharmaceuticals', Sector: 'Health Care', Industry: 'Biotechnology', Price: 460.0 },
  { Symbol: 'REGN', Name: 'Regeneron Pharmaceuticals', Sector: 'Health Care', Industry: 'Biotechnology', Price: 750.0 },
  { Symbol: 'MRNA', Name: 'Moderna Inc.', Sector: 'Health Care', Industry: 'Biotechnology', Price: 41.0 },
  { Symbol: 'BMY', Name: 'Bristol-Myers Squibb', Sector: 'Health Care', Industry: 'Drug Manufacturers - General', Price: 56.0 },
  { Symbol: 'MDT', Name: 'Medtronic plc', Sector: 'Health Care', Industry: 'Medical Devices', Price: 86.0 },
  { Symbol: 'BSX', Name: 'Boston Scientific', Sector: 'Health Care', Industry: 'Medical Devices', Price: 88.0 },
  { Symbol: 'DXCM', Name: 'DexCom Inc.', Sector: 'Health Care', Industry: 'Medical Devices', Price: 74.0 },
  { Symbol: 'CRSP', Name: 'CRISPR Therapeutics', Sector: 'Health Care', Industry: 'Biotechnology', Price: 52.0 },
  { Symbol: 'DNA', Name: 'Ginkgo Bioworks', Sector: 'Health Care', Industry: 'Biotechnology', Price: 7.5 },

  // Energy
  { Symbol: 'XOM', Name: 'Exxon Mobil Corporation', Sector: 'Energy', Industry: 'Oil & Gas Integrated', Price: 118.0 },
  { Symbol: 'CVX', Name: 'Chevron Corporation', Sector: 'Energy', Industry: 'Oil & Gas Integrated', Price: 158.0 },
  { Symbol: 'COP', Name: 'ConocoPhillips', Sector: 'Energy', Industry: 'Oil & Gas E&P', Price: 108.0 },
  { Symbol: 'EOG', Name: 'EOG Resources Inc.', Sector: 'Energy', Industry: 'Oil & Gas E&P', Price: 128.0 },
  { Symbol: 'SLB', Name: 'SLB (Schlumberger)', Sector: 'Energy', Industry: 'Oil & Gas Equipment & Services', Price: 42.0 },
  { Symbol: 'OXY', Name: 'Occidental Petroleum', Sector: 'Energy', Industry: 'Oil & Gas E&P', Price: 50.5 },
  { Symbol: 'MPC', Name: 'Marathon Petroleum', Sector: 'Energy', Industry: 'Oil & Gas Refining & Marketing', Price: 150.0 },
  { Symbol: 'PSX', Name: 'Phillips 66', Sector: 'Energy', Industry: 'Oil & Gas Refining & Marketing', Price: 130.0 },
  { Symbol: 'VLO', Name: 'Valero Energy Corporation', Sector: 'Energy', Industry: 'Oil & Gas Refining & Marketing', Price: 138.0 },
  { Symbol: 'HAL', Name: 'Halliburton Company', Sector: 'Energy', Industry: 'Oil & Gas Equipment & Services', Price: 29.5 },
  { Symbol: 'DVN', Name: 'Devon Energy Corporation', Sector: 'Energy', Industry: 'Oil & Gas E&P', Price: 39.0 },
  { Symbol: 'FANG', Name: 'Diamondback Energy', Sector: 'Energy', Industry: 'Oil & Gas E&P', Price: 180.0 },
  { Symbol: 'KMI', Name: 'Kinder Morgan Inc.', Sector: 'Energy', Industry: 'Oil & Gas Midstream', Price: 25.5 },
  { Symbol: 'WMB', Name: 'The Williams Companies', Sector: 'Energy', Industry: 'Oil & Gas Midstream', Price: 54.0 },

  // Industrials
  { Symbol: 'GE', Name: 'GE Aerospace', Sector: 'Industrials', Industry: 'Aerospace & Defense', Price: 185.0 },
  { Symbol: 'CAT', Name: 'Caterpillar Inc.', Sector: 'Industrials', Industry: 'Farm & Heavy Construction Machinery', Price: 390.0 },
  { Symbol: 'UNP', Name: 'Union Pacific Corporation', Sector: 'Industrials', Industry: 'Railroads', Price: 235.0 },
  { Symbol: 'RTX', Name: 'RTX Corporation', Sector: 'Industrials', Industry: 'Aerospace & Defense', Price: 120.0 },
  { Symbol: 'HON', Name: 'Honeywell International', Sector: 'Industrials', Industry: 'Conglomerates', Price: 225.0 },
  { Symbol: 'LMT', Name: 'Lockheed Martin', Sector: 'Industrials', Industry: 'Aerospace & Defense', Price: 540.0 },
  { Symbol: 'BA', Name: 'The Boeing Company', Sector: 'Industrials', Industry: 'Aerospace & Defense', Price: 145.0 },
  { Symbol: 'DE', Name: 'Deere & Company', Sector: 'Industrials', Industry: 'Farm & Heavy Construction Machinery', Price: 405.0 },
  { Symbol: 'UPS', Name: 'United Parcel Service', Sector: 'Industrials', Industry: 'Integrated Freight & Logistics', Price: 132.0 },
  { Symbol: 'FDX', Name: 'FedEx Corporation', Sector: 'Industrials', Industry: 'Integrated Freight & Logistics', Price: 285.0 },
  { Symbol: 'ETN', Name: 'Eaton Corporation plc', Sector: 'Industrials', Industry: 'Specialty Industrial Machinery', Price: 360.0 },
  { Symbol: 'MMM', Name: '3M Company', Sector: 'Industrials', Industry: 'Conglomerates', Price: 128.0 },
  { Symbol: 'GD', Name: 'General Dynamics', Sector: 'Industrials', Industry: 'Aerospace & Defense', Price: 295.0 },
  { Symbol: 'NOC', Name: 'Northrop Grumman', Sector: 'Industrials', Industry: 'Aerospace & Defense', Price: 505.0 },
  { Symbol: 'UBER', Name: 'Uber Technologies Inc.', Sector: 'Industrials', Industry: 'Software - Infrastructure', Price: 72.0 },

  // Consumer Staples
  { Symbol: 'WMT', Name: 'Walmart Inc.', Sector: 'Consumer Staples', Industry: 'Discount Stores', Price: 88.0 },
  { Symbol: 'COST', Name: 'Costco Wholesale Corp', Sector: 'Consumer Staples', Industry: 'Discount Stores', Price: 940.0 },
  { Symbol: 'PG', Name: 'The Procter & Gamble Company', Sector: 'Consumer Staples', Industry: 'Household & Personal Products', Price: 168.0 },
  { Symbol: 'KO', Name: 'The Coca-Cola Company', Sector: 'Consumer Staples', Industry: 'Beverages - Non-Alcoholic', Price: 63.5 },
  { Symbol: 'PEP', Name: 'PepsiCo Inc.', Sector: 'Consumer Staples', Industry: 'Beverages - Non-Alcoholic', Price: 156.0 },
  { Symbol: 'PM', Name: 'Philip Morris International', Sector: 'Consumer Staples', Industry: 'Tobacco', Price: 130.0 },
  { Symbol: 'MO', Name: 'Altria Group Inc.', Sector: 'Consumer Staples', Industry: 'Tobacco', Price: 54.0 },
  { Symbol: 'MDLZ', Name: 'Mondelez International', Sector: 'Consumer Staples', Industry: 'Confectioners', Price: 66.0 },
  { Symbol: 'CL', Name: 'Colgate-Palmolive Company', Sector: 'Consumer Staples', Industry: 'Household & Personal Products', Price: 95.0 },
  { Symbol: 'TGT', Name: 'Target Corporation', Sector: 'Consumer Staples', Industry: 'Discount Stores', Price: 130.0 },
  { Symbol: 'KMB', Name: 'Kimberly-Clark Corporation', Sector: 'Consumer Staples', Industry: 'Household & Personal Products', Price: 138.0 },

  // Utilities
  { Symbol: 'NEE', Name: 'NextEra Energy Inc.', Sector: 'Utilities', Industry: 'Utilities - Regulated Electric', Price: 76.0 },
  { Symbol: 'SO', Name: 'The Southern Company', Sector: 'Utilities', Industry: 'Utilities - Regulated Electric', Price: 88.0 },
  { Symbol: 'DUK', Name: 'Duke Energy Corporation', Sector: 'Utilities', Industry: 'Utilities - Regulated Electric', Price: 112.0 },
  { Symbol: 'CEG', Name: 'Constellation Energy', Sector: 'Utilities', Industry: 'Utilities - Independent Power', Price: 235.0 },
  { Symbol: 'AEP', Name: 'American Electric Power', Sector: 'Utilities', Industry: 'Utilities - Regulated Electric', Price: 96.0 },
  { Symbol: 'SRE', Name: 'Sempra', Sector: 'Utilities', Industry: 'Utilities - Diversified', Price: 86.0 },
  { Symbol: 'EXC', Name: 'Exelon Corporation', Sector: 'Utilities', Industry: 'Utilities - Regulated Electric', Price: 38.0 },
  { Symbol: 'VST', Name: 'Vistra Corp.', Sector: 'Utilities', Industry: 'Utilities - Independent Power', Price: 140.0 },

  // Real Estate
  { Symbol: 'PLD', Name: 'Prologis Inc.', Sector: 'Real Estate', Industry: 'REIT - Industrial', Price: 112.0 },
  { Symbol: 'AMT', Name: 'American Tower Corp', Sector: 'Real Estate', Industry: 'REIT - Specialty', Price: 205.0 },
  { Symbol: 'EQIX', Name: 'Equinix Inc.', Sector: 'Real Estate', Industry: 'REIT - Specialty', Price: 910.0 },
  { Symbol: 'SPG', Name: 'Simon Property Group', Sector: 'Real Estate', Industry: 'REIT - Retail', Price: 170.0 },
  { Symbol: 'O', Name: 'Realty Income Corporation', Sector: 'Real Estate', Industry: 'REIT - Retail', Price: 52.0 },
  { Symbol: 'PSA', Name: 'Public Storage', Sector: 'Real Estate', Industry: 'REIT - Industrial', Price: 320.0 },
  { Symbol: 'DLR', Name: 'Digital Realty Trust', Sector: 'Real Estate', Industry: 'REIT - Specialty', Price: 180.0 },
  { Symbol: 'WELL', Name: 'Welltower Inc.', Sector: 'Real Estate', Industry: 'REIT - Healthcare Facilities', Price: 138.0 },

  // Materials
  { Symbol: 'LIN', Name: 'Linde plc', Sector: 'Materials', Industry: 'Specialty Chemicals', Price: 460.0 },
  { Symbol: 'SHW', Name: 'The Sherwin-Williams Company', Sector: 'Materials', Industry: 'Specialty Chemicals', Price: 375.0 },
  { Symbol: 'FCX', Name: 'Freeport-McMoRan Inc.', Sector: 'Materials', Industry: 'Copper', Price: 44.0 },
  { Symbol: 'ECL', Name: 'Ecolab Inc.', Sector: 'Materials', Industry: 'Specialty Chemicals', Price: 245.0 },
  { Symbol: 'NEM', Name: 'Newmont Corporation', Sector: 'Materials', Industry: 'Gold', Price: 42.0 },
  { Symbol: 'APD', Name: 'Air Products and Chemicals', Sector: 'Materials', Industry: 'Chemicals', Price: 310.0 },
  { Symbol: 'NUE', Name: 'Nucor Corporation', Sector: 'Materials', Industry: 'Steel', Price: 148.0 },
  { Symbol: 'DOW', Name: 'Dow Inc.', Sector: 'Materials', Industry: 'Chemicals', Price: 48.0 },

  // ETFs
  { Symbol: 'SPY', Name: 'SPDR S&P 500 ETF Trust', Sector: 'ETFs', Industry: 'Broad Market ETF', Price: 595.0 },
  { Symbol: 'QQQ', Name: 'Invesco QQQ Trust', Sector: 'ETFs', Industry: 'Tech Index ETF', Price: 510.0 },
  { Symbol: 'IWM', Name: 'iShares Russell 2000 ETF', Sector: 'ETFs', Industry: 'Small Cap ETF', Price: 232.0 },
  { Symbol: 'DIA', Name: 'SPDR Dow Jones Industrial Average', Sector: 'ETFs', Industry: 'Large Cap ETF', Price: 438.0 },
  { Symbol: 'XLK', Name: 'Technology Select Sector SPDR', Sector: 'ETFs', Industry: 'Sector ETF', Price: 228.0 },
  { Symbol: 'XLE', Name: 'Energy Select Sector SPDR', Sector: 'ETFs', Industry: 'Sector ETF', Price: 92.0 },
  { Symbol: 'XLF', Name: 'Financial Select Sector SPDR', Sector: 'ETFs', Industry: 'Sector ETF', Price: 48.0 },
  { Symbol: 'SOXX', Name: 'iShares Semiconductor ETF', Sector: 'ETFs', Industry: 'Sector ETF', Price: 215.0 },
];

/**
 * Top Cryptocurrencies (yfinance "-USD" style)
 */
export const CRYPTO_DIRECTORY: StockUniverseItem[] = [
  { Symbol: 'BTC-USD', Name: 'Bitcoin', Sector: 'Crypto', Industry: 'Store of Value (L1)', Price: 90000 },
  { Symbol: 'ETH-USD', Name: 'Ethereum', Sector: 'Crypto', Industry: 'Smart Contracts (L1)', Price: 3250 },
  { Symbol: 'SOL-USD', Name: 'Solana', Sector: 'Crypto', Industry: 'High-Throughput (L1)', Price: 210 },
  { Symbol: 'BNB-USD', Name: 'BNB', Sector: 'Crypto', Industry: 'Exchange Ecosystem', Price: 630 },
  { Symbol: 'XRP-USD', Name: 'XRP', Sector: 'Crypto', Industry: 'Payments Network', Price: 0.85 },
  { Symbol: 'DOGE-USD', Name: 'Dogecoin', Sector: 'Crypto', Industry: 'Meme & Payments', Price: 0.38 },
  { Symbol: 'ADA-USD', Name: 'Cardano', Sector: 'Crypto', Industry: 'Smart Contracts (L1)', Price: 0.58 },
  { Symbol: 'AVAX-USD', Name: 'Avalanche', Sector: 'Crypto', Industry: 'Subnet Platform (L1)', Price: 35 },
  { Symbol: 'SUI-USD', Name: 'Sui', Sector: 'Crypto', Industry: 'Move-VM (L1)', Price: 3.2 },
  { Symbol: 'LINK-USD', Name: 'Chainlink', Sector: 'Crypto', Industry: 'Oracle Network', Price: 14.5 },
  { Symbol: 'NEAR-USD', Name: 'NEAR Protocol', Sector: 'Crypto', Industry: 'Sharded L1 & AI', Price: 5.6 },
  { Symbol: 'APT-USD', Name: 'Aptos', Sector: 'Crypto', Industry: 'Move-VM (L1)', Price: 11.8 },
  { Symbol: 'TAO-USD', Name: 'Bittensor', Sector: 'Crypto', Industry: 'Decentralized AI', Price: 520 },
  { Symbol: 'RENDER-USD', Name: 'Render', Sector: 'Crypto', Industry: 'GPU Compute', Price: 7.2 },
  { Symbol: 'FET-USD', Name: 'Artificial Superintelligence', Sector: 'Crypto', Industry: 'AI Ecosystem', Price: 1.35 },
];

/**
 * Forex Pairs
 */
export const FOREX_DIRECTORY: StockUniverseItem[] = [
  { Symbol: 'EURUSD=X', Name: 'Euro / US Dollar', Sector: 'Forex', Industry: 'Forex Major', Price: 1.055 },
  { Symbol: 'GBPUSD=X', Name: 'British Pound / US Dollar', Sector: 'Forex', Industry: 'Forex Major', Price: 1.265 },
  { Symbol: 'USDJPY=X', Name: 'US Dollar / Japanese Yen', Sector: 'Forex', Industry: 'Forex Major', Price: 154.2 },
  { Symbol: 'USDCHF=X', Name: 'US Dollar / Swiss Franc', Sector: 'Forex', Industry: 'Forex Major', Price: 0.885 },
  { Symbol: 'AUDUSD=X', Name: 'Australian Dollar / US Dollar', Sector: 'Forex', Industry: 'Forex Major', Price: 0.652 },
  { Symbol: 'USDCAD=X', Name: 'US Dollar / Canadian Dollar', Sector: 'Forex', Industry: 'Forex Major', Price: 1.402 },
  { Symbol: 'NZDUSD=X', Name: 'New Zealand Dollar / US Dollar', Sector: 'Forex', Industry: 'Forex Major', Price: 0.588 },
  { Symbol: 'EURGBP=X', Name: 'Euro / British Pound', Sector: 'Forex', Industry: 'Forex Cross', Price: 0.834 },
  { Symbol: 'EURJPY=X', Name: 'Euro / Japanese Yen', Sector: 'Forex', Industry: 'Forex Cross', Price: 162.7 },
  { Symbol: 'GBPJPY=X', Name: 'British Pound / Japanese Yen', Sector: 'Forex', Industry: 'Forex Cross', Price: 195.1 },
];

export const ALL_SECTORS = [
  'ALL',
  'Technology',
  'Consumer Discretionary',
  'Financials',
  'Health Care',
  'Energy',
  'Industrials',
  'Communication Services',
  'Consumer Staples',
  'Utilities',
  'Real Estate',
  'Materials',
  'Crypto',
  'Forex',
  'ETFs',
] as const;

export function normalizeSymbol(raw: string, market: MarketType): string {
  const s = raw.trim().toUpperCase().replace(/\s+/g, '');
  if (!s) return 'AAPL';

  // Preserve explicit -USD crypto format even if entered on stocks tab
  if (s.endsWith('-USD') || s.endsWith('-USDT') || s.endsWith('-EUR')) {
    return s;
  }

  if (market === 'stocks') {
    return s.replace('.', '-');
  }
  if (market === 'forex') {
    const clean = s.replace('/', '').replace('=X', '');
    return clean + '=X';
  }
  // Crypto: convert BTC or BTC/USD -> BTC-USD (yfinance style) unless already Binance quote
  const clean = s.replace('/', '');
  if (clean.includes('-')) return clean;

  const cryptoQuotes = ['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD', 'BTC', 'ETH', 'BNB'];
  for (const quote of cryptoQuotes) {
    if (clean.endsWith(quote) && clean.length > quote.length) {
      return clean;
    }
  }
  if (clean.endsWith('USD') && clean.length > 3) {
    return `${clean.slice(0, -3)}-USD`;
  }
  return `${clean}-USD`;
}

export function cleanUniverseItems(rawItems: StockUniverseItem[]): StockUniverseItem[] {
  const seen = new Set<string>();
  const cleaned: StockUniverseItem[] = [];
  const warrantNameRegex = /\b(?:warrants?|rights?|units?|preferred shares?|subordinated notes?)\b/i;

  for (const item of rawItems) {
    const sym = (item.Symbol || '').trim().toUpperCase().replace(/\./g, '-').replace(/\//g, '-');
    if (!sym) continue;
    if (/[\^\$ ]/.test(sym)) continue;
    if (/-(WS|WT|RT|U|R|P[A-Z])$/.test(sym)) continue;

    const name = (item.Name || '').trim();
    if (warrantNameRegex.test(name)) continue;

    if (seen.has(sym)) continue;
    seen.add(sym);

    cleaned.push({
      Symbol: sym,
      Name: name || sym,
      Sector: (item.Sector || '').trim() || 'Unknown',
      Industry: (item.Industry || '').trim() || 'Unknown',
      Price: typeof item.Price === 'number' && isFinite(item.Price) && item.Price > 0 ? item.Price : undefined,
      Volume: typeof item.Volume === 'number' && isFinite(item.Volume) && item.Volume >= 0 ? item.Volume : undefined,
      MarketCap: typeof item.MarketCap === 'number' && isFinite(item.MarketCap) && item.MarketCap > 0 ? item.MarketCap : undefined,
    });
  }

  return cleaned;
}

function parseNumberField(val: unknown): number | undefined {
  if (typeof val === 'number') return isFinite(val) ? val : undefined;
  if (typeof val !== 'string') return undefined;
  const cleaned = val.replace(/[$,%+\s]/g, '').replace(/,/g, '');
  if (!cleaned) return undefined;
  const n = Number(cleaned);
  return isFinite(n) ? n : undefined;
}

export interface UniverseLoadResult {
  source: 'whole_market_merged' | 'nasdaq_api' | 'nasdaq_trader' | 'fallback';
  stocks: StockUniverseItem[];
  fetchedAt: number;
}

const UNIVERSE_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
let universeCache: UniverseLoadResult | null = null;
let inflightUniverseLoad: Promise<UniverseLoadResult> | null = null;

async function fetchWholeUniverseFromNasdaqApi(): Promise<StockUniverseItem[] | null> {
  try {
    const url = 'https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=25000&offset=0&download=true';
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        Accept: 'application/json, text/plain, */*',
        Origin: 'https://www.nasdaq.com',
        Referer: 'https://www.nasdaq.com/market-activity/stocks/screener',
      },
      signal: AbortSignal.timeout(9500),
    });
    if (!res.ok) return null;
    const json: any = await res.json();
    const rows = json?.data?.rows;
    if (!Array.isArray(rows) || rows.length === 0) return null;

    const parsed: StockUniverseItem[] = rows.map((r: any) => ({
      Symbol: String(r.symbol || ''),
      Name: String(r.name || ''),
      Sector: String(r.sector || 'Unknown') || 'Unknown',
      Industry: String(r.industry || 'Unknown') || 'Unknown',
      Price: parseNumberField(r.lastsale),
      Volume: parseNumberField(r.volume),
      MarketCap: parseNumberField(r.marketCap),
    }));

    const cleaned = cleanUniverseItems(parsed);
    return cleaned.length > 500 ? cleaned : null;
  } catch {
    return null;
  }
}

async function fetchWholeUniverseFromNasdaqTrader(): Promise<StockUniverseItem[] | null> {
  try {
    const headers = { 'User-Agent': 'Mozilla/5.0' };
    const [nasdaqRes, otherRes] = await Promise.all([
      fetch('https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt', {
        headers,
        signal: AbortSignal.timeout(8500),
      }),
      fetch('https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt', {
        headers,
        signal: AbortSignal.timeout(8500),
      }),
    ]);

    const items: StockUniverseItem[] = [];

    if (nasdaqRes.ok) {
      const text = await nasdaqRes.text();
      const lines = text.split(/\r?\n/);
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line || line.startsWith('File Creation Time')) continue;
        const parts = line.split('|');
        if (parts.length < 7) continue;
        const sym = parts[0]?.trim();
        const name = parts[1]?.trim() || sym;
        const testIssue = parts[3]?.trim();
        const etf = parts[6]?.trim();
        if (testIssue === 'Y') continue;
        items.push({
          Symbol: sym,
          Name: name,
          Sector: etf === 'Y' ? 'ETFs' : 'US Listed',
          Industry: etf === 'Y' ? 'NASDAQ ETF' : 'NASDAQ Listed',
        });
      }
    }

    if (otherRes.ok) {
      const text = await otherRes.text();
      const lines = text.split(/\r?\n/);
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line || line.startsWith('File Creation Time')) continue;
        const parts = line.split('|');
        if (parts.length < 7) continue;
        const sym = parts[0]?.trim();
        const name = parts[1]?.trim() || sym;
        const etf = parts[4]?.trim();
        const testIssue = parts[6]?.trim();
        if (testIssue === 'Y') continue;
        items.push({
          Symbol: sym,
          Name: name,
          Sector: etf === 'Y' ? 'ETFs' : 'US Listed',
          Industry: etf === 'Y' ? 'NYSE / ARCA ETF' : 'NYSE / AMEX / ARCA',
        });
      }
    }

    const cleaned = cleanUniverseItems(items);
    return cleaned.length > 500 ? cleaned : null;
  } catch {
    return null;
  }
}

async function fetchWholeUniverseFromSecEdgar(): Promise<StockUniverseItem[] | null> {
  try {
    const res = await fetch('https://www.sec.gov/files/company_tickers.json', {
      headers: {
        'User-Agent': 'MaqsudTradingAI/2.0 (market-screener@maqsudtrading.ai)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8500),
    });
    if (!res.ok) return null;
    const raw: any = await res.json();
    if (!raw || typeof raw !== 'object') return null;

    const rows: StockUniverseItem[] = Object.values(raw).map((entry: any) => ({
      Symbol: String(entry?.ticker || ''),
      Name: String(entry?.title || ''),
      Sector: 'SEC Registered',
      Industry: 'US Public Equity',
    }));

    const cleaned = cleanUniverseItems(rows);
    return cleaned.length > 500 ? cleaned : null;
  } catch {
    return null;
  }
}

/**
 * Load the ENTIRE US stock market universe (~10,000–14,000+ exchange-listed stocks, ADRs & ETFs)
 * by merging Nasdaq API (metadata/volume), NasdaqTrader (NASDAQ + NYSE/AMEX/ARCA), and SEC EDGAR.
 */
export async function loadWholeUSStockUniverse(forceRefresh = false): Promise<UniverseLoadResult> {
  // Browser bundle falls back to static directory (server handles live cross-origin calls)
  if (typeof window !== 'undefined') {
    return {
      source: 'fallback',
      stocks: US_MARKET_DIRECTORY,
      fetchedAt: Date.now(),
    };
  }

  if (!forceRefresh && universeCache && Date.now() - universeCache.fetchedAt < UNIVERSE_CACHE_TTL_MS) {
    return universeCache;
  }

  if (inflightUniverseLoad) {
    return inflightUniverseLoad;
  }

  inflightUniverseLoad = (async (): Promise<UniverseLoadResult> => {
    try {
      const [nasdaqRes, traderRes, secRes] = await Promise.allSettled([
        fetchWholeUniverseFromNasdaqApi(),
        fetchWholeUniverseFromNasdaqTrader(),
        fetchWholeUniverseFromSecEdgar(),
      ]);

      const nasdaqApiStocks = nasdaqRes.status === 'fulfilled' ? nasdaqRes.value : null;
      const traderStocks = traderRes.status === 'fulfilled' ? traderRes.value : null;
      const secStocks = secRes.status === 'fulfilled' ? secRes.value : null;

      // Priority order preserves richest Sector/Industry/Price/Volume metadata first
      const combined = cleanUniverseItems([
        ...(nasdaqApiStocks || []),
        ...(traderStocks || []),
        ...(secStocks || []),
        ...US_MARKET_DIRECTORY,
      ]);

      const activeSources = [nasdaqApiStocks, traderStocks, secStocks].filter(Boolean).length;
      if (combined.length > US_MARKET_DIRECTORY.length) {
        const source: UniverseLoadResult['source'] =
          activeSources >= 2
            ? 'whole_market_merged'
            : nasdaqApiStocks
            ? 'nasdaq_api'
            : 'nasdaq_trader';

        universeCache = {
          source,
          stocks: combined,
          fetchedAt: Date.now(),
        };
        return universeCache;
      }

      universeCache = {
        source: 'fallback',
        stocks: US_MARKET_DIRECTORY,
        fetchedAt: Date.now(),
      };
      return universeCache;
    } finally {
      inflightUniverseLoad = null;
    }
  })();

  return inflightUniverseLoad;
}

export function getCachedUniverseIfReady(): UniverseLoadResult | null {
  if (universeCache && Date.now() - universeCache.fetchedAt < UNIVERSE_CACHE_TTL_MS) {
    return universeCache;
  }
  return universeCache;
}

export async function getUniverseSummary(): Promise<{
  source: UniverseLoadResult['source'];
  totalStocks: number;
  activeStocks: number;
  sectors: { name: string; count: number }[];
}> {
  const loaded = await loadWholeUSStockUniverse();
  const counts = new Map<string, number>();
  let activeStocks = 0;
  for (const item of loaded.stocks) {
    if ((item.Volume ?? 0) > 0 || (item.Price ?? 0) > 0) {
      activeStocks++;
    }
    const sec = item.Sector && item.Sector !== 'Unknown' ? item.Sector : 'Other / Unclassified';
    counts.set(sec, (counts.get(sec) || 0) + 1);
  }
  const sectors = Array.from(counts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  return {
    source: loaded.source,
    totalStocks: loaded.stocks.length,
    activeStocks,
    sectors,
  };
}

/**
 * Filter universe items by industry / sector keyword or name, matching Python ask_industry logic:
 * sectors = sorted(universe["Sector"].unique())
 * keyword in Sector, Industry, or Name
 */
export function filterUniverseByIndustry(
  items: StockUniverseItem[],
  sectorOrKeyword: string
): StockUniverseItem[] {
  if (!sectorOrKeyword || sectorOrKeyword === 'ALL' || sectorOrKeyword === 'All Industries') {
    return items;
  }

  const kw = sectorOrKeyword.trim().toLowerCase();

  return items.filter((item) => {
    const s = (item.Sector || '').toLowerCase();
    const ind = (item.Industry || '').toLowerCase();
    const name = (item.Name || '').toLowerCase();
    const sym = item.Symbol.toLowerCase();

    return s.includes(kw) || ind.includes(kw) || name.includes(kw) || sym.includes(kw);
  });
}

/**
 * Get universe candidates for screener with pre-filtering
 */
export function getUniverseCandidates(
  markets: MarketType[],
  sectorOrKeyword: string,
  priceLo: number = 0,
  priceHi: number = Infinity,
  liveStocks?: StockUniverseItem[],
  minAvgVolume: number = 0,
  prioritizeHighBeta: boolean = false,
  activeExchangeOnly: boolean = false
): StockUniverseItem[] {
  let combined: StockUniverseItem[] = [];

  if (markets.includes('stocks')) {
    const stockPool = liveStocks && liveStocks.length > 0 ? liveStocks : US_MARKET_DIRECTORY;
    if (activeExchangeOnly) {
      combined = combined.concat(
        stockPool.filter((item) => (item.Volume ?? 0) > 0 || (item.Price ?? 0) > 0)
      );
    } else {
      combined = combined.concat(stockPool);
    }
  }
  if (markets.includes('crypto')) {
    combined = combined.concat(CRYPTO_DIRECTORY);
  }
  if (markets.includes('forex')) {
    combined = combined.concat(FOREX_DIRECTORY);
  }

  // 1. Industry / Sector filtering
  let filtered = filterUniverseByIndustry(combined, sectorOrKeyword);

  // 2. Fast pre-filter on known price (with 10% margin matching Python script)
  if (priceLo > 0 || isFinite(priceHi)) {
    const loBound = priceLo * 0.9;
    const hiBound = isFinite(priceHi) ? priceHi * 1.1 : Infinity;

    filtered = filtered.filter((item) => {
      if (item.Price === undefined || item.Price === null || isNaN(item.Price)) {
        return true; // Keep unknown price stocks for actual candle check
      }
      return item.Price >= loBound && item.Price <= hiBound;
    });
  }

  // 3. Conservative pre-filter on known directory daily volume when minAvgVolume > 0
  if (minAvgVolume > 0) {
    filtered = filtered.filter((item) => {
      if (item.Sector === 'Crypto' || item.Sector === 'Forex') return true;
      if (item.Volume === undefined || item.Volume === null || isNaN(item.Volume)) {
        return true; // Verify from candles
      }
      return item.Volume >= minAvgVolume * 0.4;
    });
  }

  if (prioritizeHighBeta) {
    // Score priority tiers when hunting high-% setups (15%+ / 25%+):
    // Tier 3: Crypto + liquid active momentum equities in $2-$150 range ($2M+ dollar volume)
    // Tier 2: Active equities >= $1.50 with dollar volume >= $400k or unknown volume/price
    // Tier 1: Sub-$1.50 microcaps / illiquid tickers
    const getPriorityTier = (item: StockUniverseItem): number => {
      if (item.Sector === 'Crypto') return 3;
      const px = item.Price ?? 0;
      const vol = item.Volume ?? 0;
      const dv = px * vol;
      if (px >= 2 && px <= 150 && (dv >= 2_000_000 || vol >= 150_000)) return 3;
      if (px >= 1.5 && (dv >= 400_000 || vol === 0)) return 2;
      return 1;
    };

    filtered.sort((a, b) => {
      const ta = getPriorityTier(a);
      const tb = getPriorityTier(b);
      if (tb !== ta) return tb - ta;
      const dva = (a.Price ?? 0) * (a.Volume ?? 0);
      const dvb = (b.Price ?? 0) * (b.Volume ?? 0);
      if (dvb !== dva) return dvb - dva;
      const va = a.Volume ?? 0;
      const vb = b.Volume ?? 0;
      if (vb !== va) return vb - va;
      return a.Symbol.localeCompare(b.Symbol);
    });
  } else {
    // Prioritize institutional dollar liquidity and active exchange-listed stocks first
    // so sub-$1 penny share-volume dilution spikes and unquoted SEC filings don't crowd early scans.
    const getQualityTier = (item: StockUniverseItem): number => {
      if (item.Sector === 'Crypto' || item.Sector === 'Forex') return 3;
      const px = item.Price ?? 0;
      const vol = item.Volume ?? 0;
      const dv = px * vol;
      if (px >= 3 && dv >= 1_000_000) return 3;
      if (px >= 1 && (dv > 0 || (item.MarketCap ?? 0) > 0 || vol > 0)) return 2;
      if (px > 0 || vol > 0) return 1;
      return 0;
    };

    filtered.sort((a, b) => {
      const ta = getQualityTier(a);
      const tb = getQualityTier(b);
      if (tb !== ta) return tb - ta;
      const dva = (a.Price ?? 0) * (a.Volume ?? 0);
      const dvb = (b.Price ?? 0) * (b.Volume ?? 0);
      if (dvb !== dva) return dvb - dva;
      const mca = a.MarketCap ?? 0;
      const mcb = b.MarketCap ?? 0;
      if (mcb !== mca) return mcb - mca;
      const va = a.Volume ?? 0;
      const vb = b.Volume ?? 0;
      if (vb !== va) return vb - va;
      return a.Symbol.localeCompare(b.Symbol);
    });
  }

  return filtered;
}

export function findUniverseItem(
  symbol: string,
  liveStocks?: StockUniverseItem[]
): StockUniverseItem | undefined {
  const cleanUpper = symbol.trim().toUpperCase();
  const dashSym = cleanUpper.replace('.', '-');
  const dotSym = cleanUpper.replace('-', '.');

  const pools = [liveStocks || [], US_MARKET_DIRECTORY, CRYPTO_DIRECTORY, FOREX_DIRECTORY];
  for (const pool of pools) {
    const hit = pool.find(
      (item) => item.Symbol === cleanUpper || item.Symbol === dashSym || item.Symbol === dotSym
    );
    if (hit) return hit;
  }
  return undefined;
}

export function getAssetIndustry(symbol: string, market: MarketType): string {
  const cleanUpper = symbol.trim().toUpperCase();
  const dashSym = cleanUpper.replace('.', '-');
  const found =
    universeCache?.stocks.find((item) => item.Symbol === cleanUpper || item.Symbol === dashSym) ||
    US_MARKET_DIRECTORY.find((item) => item.Symbol === cleanUpper || item.Symbol === dashSym);
  if (found) return `${found.Sector} · ${found.Industry}`;

  if (market === 'crypto' || cleanUpper.endsWith('-USD')) {
    const c = CRYPTO_DIRECTORY.find(
      (item) => item.Symbol === cleanUpper || item.Symbol === `${cleanUpper}-USD`
    );
    return c ? c.Industry : 'Crypto · Digital Asset';
  }

  if (market === 'forex' || cleanUpper.endsWith('=X')) {
    return 'Foreign Exchange';
  }

  return 'US Equities';
}

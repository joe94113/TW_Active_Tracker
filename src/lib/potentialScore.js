export const researchFields = {
  trend: { label: '產業趨勢', max: 20, hint: '未來 2～3 年需求來自哪裡？請查公司法說、年報或產業研究。' },
  orders: { label: '訂單驗證', max: 15, hint: '核對公司公告、漲價、供給吃緊、長約或新客戶。' },
  outlook: { label: '估值空間', max: 5, hint: '比較獲利預估與上次展望，確認獲利能否上修。' },
};

export function validEvidence(record, marketDate) {
  if (typeof record?.supported !== 'boolean' || !Object.hasOwn(researchFields, record.key)) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(record.date) || !marketDate || record.date > marketDate) return false;
  const date = Date.parse(record.date);
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== record.date) return false;
  if (Date.parse(marketDate) - date > 180 * 86400000) return false;
  if (typeof record.detail !== 'string' || !record.detail.trim() || typeof record.url !== 'string') return false;
  try {
    const url = new URL(record.url);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function band(score) {
  if (score >= 85) return '優先研究';
  if (score >= 75) return '等待量價確認';
  if (score >= 65) return '持續觀察';
  return '暫時跳過';
}

export function scoreFactors(factors) {
  let score = 0;
  let pendingPoints = 0;
  for (const { points, max } of factors) {
    if (Number.isFinite(points)) score += points;
    else pendingPoints += max;
  }
  const grade = band(score) === band(score + pendingPoints) ? band(score) : '待補資料';
  return { score, pendingPoints, grade };
}

export function reviewFactors(item, records, marketDate, personal = false) {
  const valid = records.filter(row => validEvidence(row, marketDate));
  const factors = item.factors.map(factor => {
    const review = valid.find(row => row.key === factor.key);
    if (!review) return factor;
    return {
      ...factor,
      points: review.supported ? factor.max : 0,
      source: personal ? '個人查證' : review.source,
      url: review.url,
      date: review.date,
      detail: review.detail.trim(),
    };
  });
  return { ...item, factors, ...scoreFactors(factors) };
}

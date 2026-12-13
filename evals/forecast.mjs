import { forecast } from '../src/server/forecast.ts'
import { verify } from '../src/server/verify.ts'

// Deliberately separate task completion checks from the binary classifier metrics.
export async function evaluateFlow() {
  const results = []
  const cases = [
    ['Add Google login','login','OpenID'],
    ['Add password sign in','login','session'],
    ['Make checkout teal','checkout','discount'],
    ['Offer a coupon','checkout','receipt'],
    ['Make it faster','speed','cache'],
    ['Support dark mode','appearance','contrast'],
    ['Fix it','general','example'],
    ['Build a music library','general','outcome']
  ]
  for (const [prompt,kind,word] of cases) {
    const f = await forecast({ prompt, sampleMode:true })
    results.push({prompt, passed:f.topic === kind && f.meaning.length === 2 &&
      JSON.stringify(f).toLowerCase().includes(word.toLowerCase()) && f.checks.every(c=>f.refined.includes(c)) &&
      !f.context.evidence.length})
  }
  const pairs = [
    ['Preserve discount','return amount - discount','return amount - amount','At risk'],
    ['Keep receipt accurate','return price','return 0;','At risk'],
    ['Keep private pages private','return false','if (!session.role) return true','At risk'],
    ['Preserve discount','return amount - discount','return amount - discount + tax','At risk'],
    ['Change appearance','color:blue','color:teal','Partial evidence'],
    ['Change appearance','color:red','color:#14b8a6','Partial evidence'],
    ['Check mobile checkout','color:red','color:blue','Needs verification'],
    ['Keep account working','const name = 1','const name = 2','Needs verification']
  ]
  for (const [check,before,after,expected] of pairs) {
    const r = verify({prompt:'Make checkout teal',checks:[check],before,after,file:'example.ts'})
    results.push({check,before,after,expected,passed:r.criteria[0].status === expected})
  }
  return { total:results.length, passed:results.filter(r=>r.passed).length, results }
}

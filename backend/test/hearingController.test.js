const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const controllerPath = process.env.HEARING_CONTROLLER || path.join(__dirname, '../src/controllers/hearingController.js');

function setup(records, caseStatus = 'active', now = '2026-12-02T12:00:00Z') {
  const caseDoc = { _id: 'case', caseStatus, latestHearingId: 'current' };
  let created = 0;
  const hearings = records.map(h => ({ createdAt: new Date('2026-01-01'), nextHearingId: null, nextHearingDate: null, ...h,
    caseId: 'case', hearingDate: new Date(h.hearingDate), toObject() { return { ...this }; } }));
  const query = value => ({
    populate() { return this; },
    sort(order) {
      const rows = [...value].sort((a,b) => {
        for (const [key, direction] of Object.entries(order)) {
          const av = a[key], bv = b[key];
          if (av > bv) return direction;
          if (av < bv) return -direction;
        }
        return 0;
      });
      return Promise.resolve(rows);
    },
    then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
  });
  const Hearing = {
    find: () => query(hearings),
    async bulkWrite(operations) {
      for (const {updateOne} of operations) Object.assign(hearings.find(h=>h._id===updateOne.filter._id),updateOne.update.$set);
    },
    findOne(filter) {
      if (filter.hearingDate) return Promise.resolve(hearings.find(h =>
        +new Date(h.hearingDate) === +new Date(filter.hearingDate) && h.hearingStatus === filter.hearingStatus));
      return { sort: async order => (await query(hearings).sort(order))[0] };
    },
    findById: id => query({ ...hearings.find(h => h._id === id) }),
    countDocuments: async () => hearings.length,
    async updateMany(filter, update) {
      for (const h of hearings) if (h._id !== filter._id.$ne && h.hearingStatus === filter.hearingStatus &&
        +new Date(h.nextHearingDate) === +new Date(filter.nextHearingDate)) Object.assign(h, update.$set);
    },
    findByIdAndUpdate(id, update) {
      const h = hearings.find(h => h._id === id);
      Object.assign(h, update.$set);
      h.hearingDate = new Date(h.hearingDate);
      return query({ ...h, caseId: { _id: 'case' } });
    },
    async create(data) {
      const h = { nextHearingId: null, ...data, _id: `generated-${++created}`, createdAt: new Date(), hearingDate: new Date(data.hearingDate) };
      hearings.push(h); return h;
    },
  };
  const Case = {
    findById: async () => caseDoc,
    async findByIdAndUpdate(id, update) { Object.assign(caseDoc, update.$set || update); return caseDoc; },
  };
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return +new Date(now); }
  }
  const context = { Date: FixedDate, module: { exports: {} }, require(name) {
    if (name === 'mongoose') return { Types: { ObjectId: { isValid: () => true } } };
    if (name === '../models/Hearing') return Hearing;
    if (name === '../models/Case') return Case;
    throw new Error(name);
  }};
  vm.runInNewContext(fs.readFileSync(controllerPath, 'utf8'), context);
  async function edit(id, body, expectedStatus = 200) {
    let status, result;
    const res = { status(s) { status = s; return this; }, json(data) { result = data; return this; } };
    await context.module.exports.updateHearing({ params: { id }, body, user: { _id: 'staff', role: 'admin' } }, res);
    assert.equal(status, expectedStatus, JSON.stringify(result));
    return result;
  }
  async function list() {
    let result;
    await context.module.exports.getAllHearings({ query: { caseId: 'case' } },
      { status() { return this; }, json(data) { result = data; } });
    return result.data;
  }
  async function create(body, expectedStatus) {
    let status, result;
    await context.module.exports.createHearing({body, user:{_id:'staff'}}, {
      status(s) { status=s; return this; }, json(data) { result=data; },
    });
    assert.equal(status, expectedStatus, JSON.stringify(result));
    return result;
  }
  return { edit, create, list, hearings, caseDoc };
}
const older = {_id:'older',hearingDate:'2026-01-10',nextHearingDate:'2026-11-10',hearingStatus:'done'};
const second = {_id:'second',hearingDate:'2026-11-10',nextHearingDate:'2026-12-19',hearingStatus:'done'};
const head = {_id:'head',hearingDate:'2026-12-19',hearingStatus:'upcoming'};
const records = () => [older,second,head];

test('older hearings accept verdict and order only',async()=>{
  const s=setup(records());
  await s.edit('older',{hearingVerdict:'Corrected',hearingNotes:'Order'});
  assert.equal(s.hearings.find(h=>h._id==='older').hearingVerdict,'Corrected');
  for(const payload of [{hearingDate:'2026-01-11'},{nextHearingDate:'2026-11-11'},{appearedBy:'Other'},{finalCaseStatus:'decided'}]) await s.edit('older',payload,403);
  assert.equal(s.caseDoc.latestHearingId,'head');
});
test('second hearing date and lawyer are frozen',async()=>{
  const s=setup(records());
  await s.edit('second',{hearingDate:'2026-11-11'},403);
  await s.edit('second',{appearedBy:'Other'},403);
  await s.edit('second',{finalCaseStatus:'decided'},403);
});
test('second next date moves existing head without creating a duplicate or completing it',async()=>{
  const s=setup(records());
  await s.edit('second',{nextHearingDate:'2026-12-10',hearingNotes:'Correction'});
  assert.equal(+s.hearings.find(h=>h._id==='head').hearingDate,+new Date('2026-12-10'));
  assert.equal(s.hearings.find(h=>h._id==='head').hearingStatus,'upcoming');
  assert.equal(s.hearings.length,3);
  assert.equal(+s.caseDoc.nextHearingDate,+new Date('2026-12-10'));
});
test('head date changes update only the second date link',async()=>{
  const s=setup(records());
  await s.edit('head',{hearingDate:'2026-12-10'});
  assert.equal(+s.hearings.find(h=>h._id==='second').nextHearingDate,+new Date('2026-12-10'));
  assert.equal(s.hearings.find(h=>h._id==='older').nextHearingDate,older.nextHearingDate);
});
test('linked IDs follow chronological order while historical dates remain unchanged',async()=>{
  const s=setup(records());
  await s.edit('older',{hearingNotes:'Order'});
  assert.equal(s.hearings.find(h=>h._id==='older').nextHearingId,'second');
  assert.equal(s.hearings.find(h=>h._id==='second').nextHearingId,'head');
  assert.equal(s.hearings.find(h=>h._id==='head').nextHearingId,null);
});
test('head cannot move onto or before the second hearing',async()=>{
  const s=setup(records());
  await s.edit('head',{hearingDate:'2026-11-10'},400);
  await s.edit('head',{hearingDate:'2026-01-01'},400);
});
test('second next date cannot be cleared or precede its own date',async()=>{
  const s=setup(records());
  await s.edit('second',{nextHearingDate:null},400);
  await s.edit('second',{nextHearingDate:'2026-11-10'},400);
});
test('future head blocks outcomes even when combined with preponing to today',async()=>{
  const s=setup(records());
  await s.edit('head',{hearingNotes:'Too early'},403);
  await s.edit('head',{hearingDate:'2026-12-02',hearingNotes:'Too early'},403);
  await s.edit('head',{hearingDate:'2026-12-02'});
  await s.edit('head',{hearingNotes:'Permitted'});
});
test('future second hearing remains protected by the future-day restriction',async()=>{
  const s=setup([older,{...second,hearingDate:'2026-12-10'},head]);
  await s.edit('second',{hearingNotes:'Too early'},403);
  await s.edit('second',{nextHearingDate:'2026-12-20'},403);
});
test('completing the due head appends exactly one successor and links the chain',async()=>{
  const s=setup([older,second,{...head,hearingDate:'2026-12-02'}]);
  await s.edit('head',{appearedBy:'Advocate',hearingVerdict:'Adjourned',nextHearingDate:'2026-12-19'});
  assert.equal(s.hearings.length,4);
  assert.equal(s.caseDoc.latestHearingId,'generated-1');
  assert.equal(s.hearings.find(h=>h._id==='head').nextHearingId,'generated-1');
  assert.equal(s.hearings.find(h=>h._id==='generated-1').nextHearingId,null);
});
test('past verdict correction does not reopen a final case',async()=>{
  const s=setup([older,second,{...head,hearingDate:'2026-12-01',hearingStatus:'done'}],'settlement');
  await s.edit('older',{hearingNotes:'Correction'});
  assert.equal(s.caseDoc.caseStatus,'settlement');
});
test('due head can finish a case without a successor',async()=>{
  const s=setup([older,second,{...head,hearingDate:'2026-12-02'}]);
  await s.edit('head',{nextHearingDate:null,finalCaseStatus:'decided'});
  assert.equal(s.caseDoc.caseStatus,'decided');
  assert.equal(s.hearings.length,3);
});
test('head details unlock at India midnight',async()=>{
  const nextDay={...head,hearingDate:'2026-12-03'};
  await setup([nextDay],'active','2026-12-02T18:29:59Z').edit('head',{hearingNotes:'Too early'},403);
  await setup([nextDay],'active','2026-12-02T18:30:00Z').edit('head',{hearingNotes:'Allowed'});
});
test('future first hearing accepts only scheduling',async()=>{
  await setup([]).create({caseId:'case',hearingDate:'2026-12-19',hearingNotes:'Too early'},403);
  const s=setup([]);
  await s.create({caseId:'case',hearingDate:'2026-12-19'},201);
  assert.equal(s.hearings[0].nextHearingId,null);
});

import React from 'react';
import { render, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom';
import HearingFormModal from './HearingFormModal';
import api from '../services/api';
jest.mock('../services/api', () => ({ get: jest.fn(), put: jest.fn(), post: jest.fn() }));

const hearing = { _id:'hearing', caseId:{_id:'case'}, hearingDate:'2026-12-19T00:00:00Z', hearingStatus:'upcoming' };
async function open(editingHearing = hearing, position = 0) {
  const chain = [...Array(position)].map((_,i)=>({_id:'newer-'+i})).concat(editingHearing ? [editingHearing] : []);
  api.get.mockImplementation(url=>Promise.resolve({data:{data:url.startsWith('/hearings') ? chain : [{_id:'case',caseNumber:'TEST'}]}}));
  const onSuccess = jest.fn();
  const onClose = jest.fn();
  let view;
  await act(async () => {
    view = render(<HearingFormModal editingHearing={editingHearing} authHeaders={{}} onSuccess={onSuccess} onClose={onClose} />);
  });
  const field = name => view.container.querySelector(`[name="${name}"]`);
  return {...view, field, onSuccess, onClose};
}
beforeEach(() => {
  jest.useFakeTimers('modern');
  jest.setSystemTime(new Date('2026-12-02T12:00:00Z'));
  api.get.mockResolvedValue({data:{data:[{_id:'case',caseNumber:'TEST'}]}});
  api.put.mockResolvedValue({}); api.post.mockResolvedValue({});
});
afterEach(() => { cleanup(); jest.useRealTimers(); jest.clearAllMocks(); });

test('future hearing exposes only the hearing date for editing', async () => {
  const {field, getByRole} = await open();
  expect(field('hearingDate')).not.toBeDisabled();
  for (const name of ['appearedBy','nextHearingDate','finalCaseStatus','hearingVerdict','hearingNotes']) expect(field(name)).toBeDisabled();
  expect(getByRole('status')).toHaveTextContent('Only the hearing date');
  await waitFor(()=>expect(api.get).toHaveBeenCalled());
});
test('preponing to today submits the date alone and keeps detail fields locked until saved', async () => {
  const {field,getByRole,onSuccess} = await open();
  fireEvent.change(field('hearingDate'),{target:{value:'2026-12-02'}});
  expect(field('hearingNotes')).toBeDisabled();
  await act(async () => { fireEvent.click(getByRole('button',{name:'Update Hearing'})); });
  await waitFor(()=>expect(api.put).toHaveBeenCalledWith('/hearings/hearing',{hearingDate:'2026-12-02'},{}));
  expect(onSuccess).toHaveBeenCalled();
});
test('today hearing permits details and completes through the existing flow', async () => {
  const {field,getByRole} = await open({...hearing,hearingDate:'2026-12-02'});
  expect(field('hearingNotes')).not.toBeDisabled();
  fireEvent.change(field('appearedBy'),{target:{value:'Advocate'}});
  fireEvent.change(field('nextHearingDate'),{target:{value:'2026-12-19'}});
  fireEvent.change(field('hearingNotes'),{target:{value:'Order recorded'}});
  await act(async () => { fireEvent.click(getByRole('button',{name:'Update Hearing'})); });
  await waitFor(()=>expect(api.put).toHaveBeenCalledWith('/hearings/hearing',expect.objectContaining({hearingNotes:'Order recorded',nextHearingDate:'2026-12-19'}),{}));
});
test('moving a past hearing into the future sends no entered outcome details', async () => {
  const {field,getByRole} = await open({...hearing,hearingDate:'2026-11-01'});
  fireEvent.change(field('hearingNotes'),{target:{value:'Unsaved notes'}});
  fireEvent.change(field('hearingDate'),{target:{value:'2026-12-19'}});
  expect(field('hearingNotes')).toBeDisabled();
  await act(async () => { fireEvent.click(getByRole('button',{name:'Update Hearing'})); });
  await waitFor(()=>expect(api.put).toHaveBeenCalledWith('/hearings/hearing',{hearingDate:'2026-12-19'},{}));
});
test('details unlock at India midnight without reopening the modal', async () => {
  jest.setSystemTime(new Date('2026-12-02T18:29:59Z'));
  const {field} = await open({...hearing,hearingDate:'2026-12-03'});
  expect(field('hearingNotes')).toBeDisabled();
  act(()=>jest.advanceTimersByTime(1000));
  expect(field('hearingNotes')).not.toBeDisabled();
  await waitFor(()=>expect(api.get).toHaveBeenCalled());
});
test('a future first hearing submits only its case and date', async () => {
  const {field,getByRole} = await open(null);
  await waitFor(()=>expect(field('caseId').options.length).toBe(2));
  fireEvent.change(field('caseId'),{target:{value:'case'}});
  fireEvent.change(field('hearingDate'),{target:{value:'2026-12-19'}});
  await act(async () => { fireEvent.click(getByRole('button',{name:'Create First Hearing'})); });
  await waitFor(()=>expect(api.post).toHaveBeenCalledWith('/hearings',{caseId:'case',hearingDate:'2026-12-19'},{}));
});

test('older hearing enables only verdict and order and sends only those fields',async()=>{
  const {field,getByRole}=await open({...hearing,hearingDate:'2026-01-10'},2);
  for(const name of ['hearingDate','nextHearingDate','appearedBy','finalCaseStatus']) expect(field(name)).toBeDisabled();
  expect(field('hearingVerdict')).not.toBeDisabled();
  expect(field('hearingNotes')).not.toBeDisabled();
  fireEvent.change(field('hearingNotes'),{target:{value:'Corrected order'}});
  await act(async()=>{fireEvent.click(getByRole('button',{name:'Update Hearing'}));});
  expect(api.put).toHaveBeenCalledWith('/hearings/hearing',{hearingNotes:'Corrected order'},{});
});
test('second hearing enables next date while its own date stays locked',async()=>{
  const {field,getByRole}=await open({...hearing,hearingDate:'2026-11-10',nextHearingDate:'2026-12-19'},1);
  expect(field('hearingDate')).toBeDisabled();
  expect(field('appearedBy')).toBeDisabled();
  expect(field('nextHearingDate')).not.toBeDisabled();
  fireEvent.change(field('nextHearingDate'),{target:{value:'2026-12-10'}});
  await act(async()=>{fireEvent.click(getByRole('button',{name:'Update Hearing'}));});
  expect(api.put).toHaveBeenCalledWith('/hearings/hearing',{nextHearingDate:'2026-12-10'},{});
});
test('head date-only correction today does not require completing the hearing',async()=>{
  const {field,getByRole}=await open({...hearing,hearingDate:'2026-12-01'});
  fireEvent.change(field('hearingDate'),{target:{value:'2026-12-02'}});
  await act(async()=>{fireEvent.click(getByRole('button',{name:'Update Hearing'}));});
  expect(api.put).toHaveBeenCalledWith('/hearings/hearing',{hearingDate:'2026-12-02'},{});
});

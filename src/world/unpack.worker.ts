import { unpackJob, type BandJob } from './codec';

onmessage = (e: MessageEvent<{ id: number; job: BandJob }>) => {
  const { id, job } = e.data;
  try {
    const out = unpackJob(job);
    postMessage({ id, out }, [out.buffer]);
  } catch (err) {
    postMessage({ id, error: String(err) });
  }
};

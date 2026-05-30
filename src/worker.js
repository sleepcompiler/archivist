import { pipeline, env } from '@xenova/transformers';

// Configure transformers.js environment for browser web workers
env.allowLocalModels = false;

let extractor = null;

// Initialize the feature extraction pipeline
async function initPipeline(sendProgress) {
  if (extractor) return extractor;

  extractor = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
    progress_callback: (progressData) => {
      if (progressData.status === 'progress') {
        sendProgress({
          type: 'progress',
          file: progressData.file,
          progress: progressData.progress,
          loaded: progressData.loaded,
          total: progressData.total
        });
      } else if (progressData.status === 'ready') {
        sendProgress({ type: 'ready' });
      }
    }
  });

  return extractor;
}

// Generate embedding vector for a string of text
async function getEmbedding(text) {
  const model = await initPipeline(() => { });
  const output = await model(text, { pooling: 'mean', normalize: true });
  return Array.from(output.data);
}

// Calculate dot product
function cosineSimilarity(vecA, vecB) {
  if (vecA.length !== vecB.length) return 0;
  let dot = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
  }
  return dot;
}

self.onmessage = async (e) => {
  const { type, payload, id } = e.data;

  try {
    if (type === 'init') {
      await initPipeline((progress) => {
        self.postMessage({ type: 'progress', payload: progress });
      });
      self.postMessage({ type: 'initialized' });
    }

    else if (type === 'embed') {
      const vector = await getEmbedding(payload.text);
      self.postMessage({ type: 'embed_result', id, payload: { vector } });
    }

    else if (type === 'categorize') {
      const { text, anchors } = payload; // anchors is an array of { category: string, textAnchor: string/vector }
      const clipVector = await getEmbedding(text);

      let bestCategory = 'Inbox';
      let maxScore = -1;

      for (const anchor of anchors) {
        let anchorVector = anchor.vector;
        if (!anchorVector && anchor.textAnchor) {
          // If anchor vector isn't cached, generate it now
          anchorVector = await getEmbedding(anchor.textAnchor);
        }

        if (anchorVector) {
          const score = cosineSimilarity(clipVector, anchorVector);
          if (score > maxScore) {
            maxScore = score;
            bestCategory = anchor.category;
          }
        }
      }

      // If similarity to all categories is extremely weak, fallback to Inbox
      if (maxScore < 0.2) {
        bestCategory = 'Inbox';
      }

      self.postMessage({
        type: 'categorize_result',
        id,
        payload: {
          category: bestCategory,
          vector: clipVector,
          score: maxScore
        }
      });
    }
  } catch (error) {
    self.postMessage({ type: 'error', id, payload: { message: error.message } });
  }
};

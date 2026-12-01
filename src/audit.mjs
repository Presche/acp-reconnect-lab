const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.length > 0;
const isId = value => typeof value === 'string' || Number.isSafeInteger(value);

function newConnection() {
  return {
    version: null,
    disconnected: false,
    pending: { client: new Map(), agent: new Map() },
    activeSessions: new Map(),
    announcedChildren: new Set(),
    resumes: new Map(),
    completedReplay: new Map(),
  };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

function getScope(connection, sessionId) {
  for (const resume of connection.resumes.values()) {
    if (resume.members.has(sessionId)) return resume;
  }
}

function activate(connection, sessionId) {
  if (!connection.activeSessions.has(sessionId)) {
    connection.activeSessions.set(sessionId, Symbol(sessionId));
  }
}

function checkUnannouncedUpdate(connection, sessionId, report) {
  if (connection.resumes.size !== 1 || connection.activeSessions.has(sessionId)
      || connection.announcedChildren.has(sessionId)) return false;
  // A pending new session or fork can legitimately send updates before its response identifies it.
  for (const request of connection.pending.client.values()) {
    if (request.method === 'session/new' || request.method === 'session/fork') return false;
  }
  const [resume] = connection.resumes.values();
  if (!resume.wantsReplay) return false;
  report('UNANNOUNCED_SESSION_UPDATE', 'The session sent an update before it was announced on this connection.', sessionId);
  resume.invalid = true;
  return true;
}

function onUpdate(connection, message, report) {
  const { sessionId, update } = message.params ?? {};
  if (!isText(sessionId) || !isObject(update) || !isText(update.sessionUpdate)) {
    report('UPDATE_SHAPE', 'Expected params.sessionId and params.update.sessionUpdate.');
    return;
  }

  const scope = getScope(connection, sessionId);
  if (!scope && checkUnannouncedUpdate(connection, sessionId, report)) return;
  if (update.sessionUpdate === 'replay_complete') {
    if (!scope?.wantsReplay) {
      report('UNEXPECTED_MARKER', 'The session has no pending resume with a replay cursor.', sessionId);
      if (scope) scope.invalid = true;
    } else if (scope.markers.has(sessionId)) {
      report('DUPLICATE_MARKER', 'The session already sent its replay_complete marker.', sessionId);
      scope.invalid = true;
    } else {
      scope.markers.add(sessionId);
    }
    return;
  }

  if (update.sessionUpdate === 'subagent_update' && isText(update.sessionId)) {
    connection.announcedChildren.add(update.sessionId);
    if (scope?.wantsReplay) scope.members.add(update.sessionId);
  }
  if (!scope) return;
  const replaying = scope.wantsReplay && !scope.markers.has(sessionId);

  if (update.sessionUpdate === 'state_update') {
    if (replaying && !connection.activeSessions.has(scope.sessionId)) {
      report('STATE_BEFORE_MARKER', 'The inactive session reported current state before its replay marker.', sessionId);
      scope.invalid = true;
    } else if (scope.sessionId === sessionId && !replaying && isText(update.state)) {
      scope.currentState = true;
    }
  }
  if (scope.sessionId === sessionId && replaying && ['user_message', 'user_message_chunk'].includes(update.sessionUpdate)
      && isText(update.messageId)) {
    scope.userMessages.add(update.messageId);
  }
}

function onRequest(connection, entry, submissions, report) {
  const { from, message, line } = entry;
  const pending = connection.pending[from];
  if (pending.has(message.id)) {
    report('IN_FLIGHT_ID_REUSED', 'A request ID was reused before its response.');
    return;
  }

  const method = message.method;
  const request = { method, params: message.params, line };
  pending.set(message.id, request);
  if (from !== 'client' || !['session/prompt', 'session/resume'].includes(method)) return;
  if (connection.version !== 2) {
    report('V2_REQUIRED', 'An initialize response must negotiate protocolVersion 2 before this request.');
    return;
  }

  const { sessionId, replayFrom, idempotencyKey, prompt } = message.params ?? {};
  if (!isText(sessionId)) {
    report('SESSION_ID_REQUIRED', 'This request requires a non-empty params.sessionId.');
    return;
  }

  if (method === 'session/resume') {
    if (connection.resumes.has(sessionId)) {
      report('TRACE_OVERLAPPING_RESUME', 'The analyzer needs one pending resume per session.', sessionId);
      return;
    }
    request.resume = {
      sessionId,
      wantsReplay: replayFrom != null,
      members: new Set([sessionId]),
      markers: new Set(),
      userMessages: new Set(),
      currentState: false,
      invalid: false,
      line,
    };
    connection.resumes.set(sessionId, request.resume);
    return;
  }

  request.sessionId = sessionId;
  if (idempotencyKey == null) return;
  if (!isText(idempotencyKey) || [...idempotencyKey].length > 255 || !Array.isArray(prompt)) {
    report('KEYED_PROMPT_SHAPE', 'Expected an idempotency key of 1–255 characters and a prompt array.', sessionId);
    return;
  }
  const key = JSON.stringify([sessionId, idempotencyKey]);
  const signature = JSON.stringify(canonical(prompt));
  if (!submissions.has(key)) submissions.set(key, { signature });
  const previous = submissions.get(key);
  if (previous.signature !== signature) {
    report('KEY_REUSED_WITH_DIFFERENT_PROMPT', 'This session already used the key for a different prompt.', sessionId);
    return;
  }
  request.submission = previous;
}

function onResponse(connection, entry, outcomes, report) {
  const { from, message, connectionId, line } = entry;
  const pending = connection.pending[from === 'agent' ? 'client' : 'agent'];
  const request = pending.get(message.id);
  if (!request) {
    report('UNMATCHED_RESPONSE', 'There is no matching request on this connection.');
    return;
  }
  pending.delete(message.id);
  if (from !== 'agent') return;

  const ok = Object.hasOwn(message, 'result');
  if (request.method === 'initialize' && ok) connection.version = message.result?.protocolVersion;
  if ((request.method === 'session/new' || request.method === 'session/fork') && ok && isText(message.result?.sessionId)) {
    activate(connection, message.result.sessionId);
  }
  if (request.method === 'session/close' && ok) {
    const sessionId = request.params?.sessionId;
    connection.activeSessions.delete(sessionId);
    connection.completedReplay.delete(sessionId);
  }
  if (request.method === 'session/prompt' && request.sessionId && ok) {
    const { sessionId, submission } = request;
    const messageId = message.result?.messageId;
    if (!isText(messageId)) {
      report('PROMPT_ACK_MISSING_MESSAGE', 'The prompt response has no messageId.', sessionId);
      return;
    }
    if (!submission) return;
    const old = submission.ack;
    const sessionEpoch = connection.activeSessions.get(sessionId);
    const sameActivity = sessionEpoch !== undefined && old?.sessionEpoch === sessionEpoch;
    const observedRetention = old && connection.completedReplay.get(sessionId)?.has(old.messageId);
    if (old && old.messageId !== messageId && (sameActivity || observedRetention)) {
      report('RETRY_CHANGED_MESSAGE', 'The retry changed the ID of a known accepted message.', sessionId);
      return;
    }
    submission.ack = { messageId, sessionEpoch };
  }
  if (!request.resume) return;

  const resume = request.resume;
  const { sessionId, wantsReplay, members, markers, currentState } = resume;
  connection.resumes.delete(sessionId);
  const missingMarkers = wantsReplay ? [...members].filter(id => !markers.has(id)) : [];
  if (ok) {
    for (const missing of missingMarkers) {
      report('REPLAY_MARKER_MISSING', 'The resume succeeded before this session sent replay_complete.', missing);
    }
    if (!currentState) report('CURRENT_STATE_MISSING', 'The resume succeeded without a current root state snapshot.', sessionId);
    activate(connection, sessionId);
    if (wantsReplay && missingMarkers.length === 0) connection.completedReplay.set(sessionId, resume.userMessages);
  }

  const resumeStatus = ok ? (currentState && missingMarkers.length === 0 && !resume.invalid ? 'succeeded' : 'invalid') : 'failed';
  let replayStatus = 'not-requested';
  if (wantsReplay) {
    if (missingMarkers.length === 0) replayStatus = 'complete';
    else if (ok) replayStatus = 'invalid';
    else if (message.error?.code === -32602 && markers.size === 0) replayStatus = 'rejected';
    else replayStatus = 'truncated';
  }
  outcomes.push({ connection: connectionId, sessionId, requestedAt: request.line, endedAt: line, resumeStatus, replayStatus });
}

function endConnection(connection, connectionId, line, result, reason) {
  for (const resume of connection.resumes.values()) {
    let replayStatus = 'not-requested';
    if (resume.wantsReplay) {
      if ([...resume.members].every(id => resume.markers.has(id))) replayStatus = 'complete';
      else replayStatus = reason === 'disconnected' ? 'truncated' : 'unresolved';
    }
    result.resumes.push({
      connection: connectionId, sessionId: resume.sessionId, requestedAt: resume.line,
      endedAt: line, resumeStatus: reason, replayStatus,
    });
  }
  for (const pending of connection.pending.client.values()) {
    if (pending.method === 'session/prompt' && pending.sessionId) {
      result.unansweredPrompts.push({
        connection: connectionId, sessionId: pending.sessionId, requestedAt: pending.line, endedAt: line, reason,
      });
    }
  }
  connection.resumes.clear();
  connection.pending.client.clear();
  connection.pending.agent.clear();
  connection.disconnected = true;
}

export async function audit(lines) {
  const connections = new Map();
  const submissions = new Map();
  const diagnostics = [];
  const result = { resumes: [], unansweredPrompts: [] };
  let line = 0;
  let frames = 0;

  for await (const input of lines) {
    line += 1;
    if (!input.trim()) continue;
    let row;
    try {
      row = JSON.parse(input);
    } catch {
      diagnostics.push({ line, code: 'TRACE_JSON', message: 'The line is not valid JSON.' });
      continue;
    }
    if (!isObject(row) || !isText(row.connection)) {
      diagnostics.push({ line, code: 'TRACE_CONNECTION', message: 'Expected a non-empty connection label.' });
      continue;
    }
    const connectionId = row.connection;
    const report = (code, message, sessionId) => diagnostics.push({ line, connection: connectionId, sessionId, code, message });
    if (!connections.has(connectionId)) connections.set(connectionId, newConnection());
    const connection = connections.get(connectionId);
    if (connection.disconnected) {
      report('TRACE_AFTER_DISCONNECT', 'Use a new connection label after a disconnect.');
      continue;
    }
    if (row.event === 'disconnect') {
      endConnection(connection, connectionId, line, result, 'disconnected');
      continue;
    }

    const { from, message } = row;
    if (!['client', 'agent'].includes(from) || !isObject(message) || message.jsonrpc !== '2.0') {
      report('TRACE_FRAME', 'Expected one JSON-RPC 2.0 object and from=client or from=agent.');
      continue;
    }
    const requestOrNotice = Object.hasOwn(message, 'method');
    const hasId = Object.hasOwn(message, 'id');
    const hasResult = Object.hasOwn(message, 'result');
    const hasError = Object.hasOwn(message, 'error');
    if ((hasId && !isId(message.id)) || (requestOrNotice && (!isText(message.method) || hasResult || hasError))
        || (!requestOrNotice && (!hasId || hasResult === hasError))) {
      report('RPC_SHAPE', 'Expected a request, notification or exactly one response result or error.');
      continue;
    }
    frames += 1;
    const entry = { from, message, connectionId, line };
    if (!requestOrNotice) onResponse(connection, entry, result.resumes, report);
    else if (hasId) onRequest(connection, entry, submissions, report);
    else if (from === 'agent' && message.method === 'session/update' && connection.version === 2) {
      onUpdate(connection, message, report);
    }
  }

  for (const [connectionId, connection] of connections) {
    if (!connection.disconnected) endConnection(connection, connectionId, line, result, 'trace-ended');
  }
  if (frames === 0) diagnostics.push({ line: 0, code: 'TRACE_EMPTY', message: 'No JSON-RPC frames were parsed.' });
  return { frames, connections: connections.size, diagnostics, ...result };
}

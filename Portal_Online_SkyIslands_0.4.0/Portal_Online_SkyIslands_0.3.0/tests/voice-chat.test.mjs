import test from 'node:test';
import assert from 'node:assert/strict';
import { PortalVoiceChat } from '../portal-web/js/multiplayer.js';

class FakeTrack {
  constructor() { this.enabled = true; this.stopped = false; }
  stop() { this.stopped = true; }
}
class FakeStream {
  constructor(tracks = [new FakeTrack()]) { this.tracks = tracks; }
  getAudioTracks() { return this.tracks; }
  getTracks() { return this.tracks; }
}
class FakePeerConnection {
  static instances = [];
  constructor(configuration) {
    this.configuration = configuration;
    this.connectionState = 'connecting';
    this.senders = [];
    this.localDescription = null;
    this.remoteDescription = null;
    FakePeerConnection.instances.push(this);
  }
  addTrack(track, stream) {
    const sender = { track, stream, replaceTrack: async (next) => { sender.track = next; } };
    this.senders.push(sender);
    return sender;
  }
  async createOffer() { return { type: 'offer', sdp: 'v=0\r\no=fake-offer' }; }
  async createAnswer() { return { type: 'answer', sdp: 'v=0\r\no=fake-answer' }; }
  async setLocalDescription(description) { this.localDescription = description; }
  async setRemoteDescription(description) { this.remoteDescription = description; }
  async addIceCandidate() {}
  close() { this.connectionState = 'closed'; }
}
class FakeAudioContext {
  static instances = [];
  constructor() {
    this.state = 'suspended';
    this.destination = { name: 'speaker-output' };
    this.resumeCalls = 0;
    this.sources = [];
    FakeAudioContext.instances.push(this);
  }
  async resume() { this.resumeCalls++; this.state = 'running'; }
  createMediaStreamSource(stream) {
    const source = {
      stream,
      connectedTo: null,
      connect(destination) { this.connectedTo = destination; },
      disconnect() { this.connectedTo = null; }
    };
    this.sources.push(source);
    return source;
  }
  async close() { this.state = 'closed'; }
}

function createClient() {
  const sent = [];
  return {
    sent,
    connected: true,
    sendVoiceSignal(target, signal) { sent.push({ target, signal }); }
  };
}
async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

test('two admins both publish microphone tracks and play incoming voice simultaneously', async (t) => {
  const original = {
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    RTCPeerConnection: globalThis.RTCPeerConnection,
    AudioContext: globalThis.AudioContext,
    MediaStream: globalThis.MediaStream
  };
  t.after(() => {
    if (original.navigator) Object.defineProperty(globalThis, 'navigator', original.navigator);
    else delete globalThis.navigator;
    if (original.RTCPeerConnection === undefined) delete globalThis.RTCPeerConnection;
    else globalThis.RTCPeerConnection = original.RTCPeerConnection;
    if (original.AudioContext === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = original.AudioContext;
    if (original.MediaStream === undefined) delete globalThis.MediaStream;
    else globalThis.MediaStream = original.MediaStream;
    FakePeerConnection.instances = [];
    FakeAudioContext.instances = [];
  });

  FakePeerConnection.instances = [];
  FakeAudioContext.instances = [];
  globalThis.RTCPeerConnection = FakePeerConnection;
  globalThis.AudioContext = FakeAudioContext;
  globalThis.MediaStream = FakeStream;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => new FakeStream() } }
  });

  const clientA = createClient();
  const clientB = createClient();
  const relayIceServers = [
    { urls: ['stun:stun.relay.metered.ca:80'] },
    { urls: ['turn:global.relay.metered.ca:80', 'turn:global.relay.metered.ca:80?transport=tcp', 'turns:global.relay.metered.ca:443?transport=tcp'], username: 'short-lived-user', credential: 'short-lived-password' }
  ];
  let aliceCredentialRequests = 0;
  let bobCredentialRequests = 0;
  const alice = new PortalVoiceChat({ client: clientA, getIceServers: async () => { aliceCredentialRequests++; return relayIceServers; } });
  const bob = new PortalVoiceChat({ client: clientB, getIceServers: async () => { bobCredentialRequests++; return relayIceServers; } });

  // Simulate each user clicking the mic button and joining voice.
  await Promise.all([alice.enableMicrophone(), bob.enableMicrophone()]);
  await Promise.all([
    alice.start('0000000000000001', [{ playerId: '0000000000000002' }]),
    bob.start('0000000000000002', [{ playerId: '0000000000000001' }])
  ]);

  const aliceReady = clientA.sent.find((item) => item.signal.type === 'ready');
  const bobReady = clientB.sent.find((item) => item.signal.type === 'ready');
  assert.ok(aliceReady && bobReady, 'both admins should announce voice readiness');

  await alice.handleSignal('0000000000000002', bobReady.signal);
  await bob.handleSignal('0000000000000001', aliceReady.signal);
  await flush();

  const aliceOffer = clientA.sent.find((item) => item.signal.description?.type === 'offer');
  assert.ok(aliceOffer, 'the deterministic offerer should publish an offer');
  await bob.handleSignal('0000000000000001', aliceOffer.signal);
  const bobAnswer = clientB.sent.find((item) => item.signal.description?.type === 'answer');
  assert.ok(bobAnswer, 'the other admin should answer');
  await alice.handleSignal('0000000000000002', bobAnswer.signal);

  const alicePeer = alice.peers.get('0000000000000002');
  const bobPeer = bob.peers.get('0000000000000001');
  assert.ok(alicePeer && bobPeer, 'both clients should retain a peer connection');
  assert.equal(alicePeer.pc.senders[0].track.enabled, true);
  assert.equal(bobPeer.pc.senders[0].track.enabled, true);
  assert.equal(aliceCredentialRequests, 1);
  assert.equal(bobCredentialRequests, 1);
  for (const peer of [alicePeer, bobPeer]) {
    assert.equal(peer.pc.configuration.iceTransportPolicy, 'relay');
    assert.ok(peer.pc.configuration.iceServers.some((server) => (Array.isArray(server.urls) ? server.urls : [server.urls]).some((url) => /^turns?:/i.test(url))));
  }
  assert.equal(alicePeer.pc.senders[0].stream, alice.localStream);
  assert.equal(bobPeer.pc.senders[0].stream, bob.localStream);

  // Deliver remote audio in both directions. Each client should route it to
  // its own output context, not merely transmit its microphone.
  const aliceReceives = new FakeStream();
  const bobReceives = new FakeStream();
  alicePeer.pc.ontrack({ streams: [aliceReceives], track: aliceReceives.getAudioTracks()[0] });
  bobPeer.pc.ontrack({ streams: [bobReceives], track: bobReceives.getAudioTracks()[0] });

  assert.equal(alicePeer.remoteSource.stream, aliceReceives);
  assert.equal(alicePeer.remoteSource.connectedTo, alice.audioContext.destination);
  assert.equal(bobPeer.remoteSource.stream, bobReceives);
  assert.equal(bobPeer.remoteSource.connectedTo, bob.audioContext.destination);
  assert.equal(alice.audioContext.state, 'running');
  assert.equal(bob.audioContext.state, 'running');

  // Muting one side must not stop that user receiving their friend's audio.
  alice.setMuted(true);
  assert.equal(alice.localStream.getAudioTracks()[0].enabled, false);
  assert.equal(alicePeer.remoteSource.connectedTo, alice.audioContext.destination);
  alice.stop({ notify: false });
  bob.stop({ notify: false });
});

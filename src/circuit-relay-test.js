import { createLibp2p } from 'libp2p';
import { webSockets } from '@libp2p/websockets';
import { noise } from '@libp2p/noise';
import { mplex } from '@libp2p/mplex';
import { kadDHT } from '@libp2p/kad-dht';
import { bootstrap } from '@libp2p/bootstrap';
import { circuitRelayServer, circuitRelayTransport } from '@libp2p/circuit-relay-v2';

// Helper to generate a random Peer ID for testing
import { createFromJSON } from '@libp2p/peer-id-factory';
import { multiaddr } from '@multiformats/multiaddr';

// Configuration for the relay node
const relayConfig = {
  transports: [webSockets(), circuitRelayTransport()],
  streamMuxers: [mplex()],
  connectionEncryption: [noise()],
  dht: kadDHT(),
  peerDiscovery: [bootstrap({ list: [] })], // No bootstrap peers for relay
  services: {
    relay: circuitRelayServer({
      reservations: {
        maxReservations: 100, // Allow up to 100 clients to reserve slots
        reservationTtl: 60 * 1000, // Reservation TTL: 60 seconds
      },
    }),
  },
};

// Configuration for the client node behind NAT
const clientConfig = {
  transports: [webSockets(), circuitRelayTransport()],
  streamMuxers: [mplex()],
  connectionEncryption: [noise()],
  dht: kadDHT(),
  peerDiscovery: [
    bootstrap({
      list: [], // Will be updated with relay's multiaddress
    }),
  ],
};

// Configuration for the discovering node
const discovererConfig = {
  transports: [webSockets(), circuitRelayTransport()],
  streamMuxers: [mplex()],
  connectionEncryption: [noise()],
  dht: kadDHT(),
  peerDiscovery: [
    bootstrap({
      list: [], // Will be updated with relay's multiaddress
    }),
  ],
};

// Main function to run the test
async function main() {
  try {
    // Create the relay node
    const relayNode = await createLibp2p(relayConfig);
    const relayPeerId = relayNode.peerId.toString();
    console.log(`Relay node started with Peer ID: ${relayPeerId}`);
    console.log(`Relay multiaddresses: ${relayNode.getMultiaddrs().join(', ')}`);

    // Get a publicly reachable multiaddress for the relay (for testing, assume WebSockets)
    const relayMultiaddr = relayNode.getMultiaddrs().find(ma => ma.toString().includes('/ws'));
    if (!relayMultiaddr) {
      throw new Error('No WebSockets multiaddress found for relay');
    }
    const relayAddrWithPeerId = `${relayMultiaddr}/p2p/${relayPeerId}`;

    // Update client and discoverer configs with relay's multiaddress
    clientConfig.peerDiscovery[0].list = [relayAddrWithPeerId];
    discovererConfig.peerDiscovery[0].list = [relayAddrWithPeerId];

    // Create the client node (behind NAT)
    const clientNode = await createLibp2p(clientConfig);
    const clientPeerId = clientNode.peerId.toString();
    console.log(`Client node started with Peer ID: ${clientPeerId}`);

    // Wait for the client to connect to the relay and get a reservation
    await new Promise(resolve => setTimeout(resolve, 2000)); // Wait for connection
    console.log(`Client multiaddresses: ${clientNode.getMultiaddrs().join(', ')}`);

    // Advertise client's relay-based multiaddress in the DHT
    const clientRelayAddr = `${relayAddrWithPeerId}/p2p-circuit/p2p/${clientPeerId}`;
    await clientNode.services.dht.put(`/ipns/${clientPeerId}`, Buffer.from(clientRelayAddr));
    console.log(`Client advertised relay address: ${clientRelayAddr}`);

    // Create the discoverer node
    const discovererNode = await createLibp2p(discovererConfig);
    const discovererPeerId = discovererNode.peerId.toString();
    console.log(`Discoverer node started with Peer ID: ${discovererPeerId}`);

    // Discover the client via the DHT
    console.log(`Discoverer searching for client Peer ID: ${clientPeerId}`);
    const provider = await discovererNode.services.dht.findProviders(`/ipns/${clientPeerId}`);
    let discoveredAddr;
    for await (const prov of provider) {
      discoveredAddr = prov.multiaddrs.find(ma => ma.toString().includes('/p2p-circuit'));
      if (discoveredAddr) break;
    }

    if (!discoveredAddr) {
      throw new Error('Failed to discover client’s relay address');
    }
    console.log(`Discovered client address: ${discoveredAddr}`);

    // Dial the client via the relay
    const stream = await discovererNode.dialProtocol(discoveredAddr, '/chat/1.0.0');
    console.log('Connected to client via relay!');

    // Send a test message
    const message = Buffer.from('Hello from discoverer!');
    await stream.sink([message]);
    console.log('Sent test message to client');

    // Listen for messages from the client
    clientNode.handle('/chat/1.0.0', async ({ stream }) => {
      for await (const data of stream.source) {
        console.log(`Client received message: ${data.toString()}`);
      }
    });

    // Cleanup after 10 seconds
    setTimeout(async () => {
      await discovererNode.stop();
      await clientNode.stop();
      await relayNode.stop();
      console.log('All nodes stopped');
    }, 10000);
  } catch (error) {
    console.error('Error:', error);
  }
}

// Run the test
main();

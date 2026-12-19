import {
  CreateTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  ResourceNotFoundException,
} from '@aws-sdk/client-dynamodb';
import { loadConfig } from '../config.js';

export async function ensureTable(config = loadConfig()): Promise<void> {
  if (config.storageAdapter !== 'dynamodb') {
    console.log('STORAGE_ADAPTER is memory; skipping DynamoDB migration.');
    return;
  }

  const client = new DynamoDBClient({
    region: config.awsRegion,
    endpoint: config.dynamodbEndpoint || undefined,
    credentials: config.dynamodbEndpoint
      ? {
          accessKeyId: process.env.AWS_ACCESS_KEY_ID || 'dummy',
          secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'dummy',
        }
      : undefined,
  });

  try {
    await client.send(new DescribeTableCommand({ TableName: config.tableName }));
    console.log(`Table ${config.tableName} already exists.`);
    client.destroy();
    return;
  } catch (err) {
    if (!(err instanceof ResourceNotFoundException)) {
      client.destroy();
      throw err;
    }
  }

  await client.send(
    new CreateTableCommand({
      TableName: config.tableName,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: 'PK', AttributeType: 'S' },
        { AttributeName: 'SK', AttributeType: 'S' },
        { AttributeName: 'GSI1PK', AttributeType: 'S' },
        { AttributeName: 'GSI1SK', AttributeType: 'S' },
        { AttributeName: 'GSI2PK', AttributeType: 'S' },
        { AttributeName: 'GSI2SK', AttributeType: 'S' },
      ],
      KeySchema: [
        { AttributeName: 'PK', KeyType: 'HASH' },
        { AttributeName: 'SK', KeyType: 'RANGE' },
      ],
      GlobalSecondaryIndexes: [
        {
          IndexName: 'GSI1',
          KeySchema: [
            { AttributeName: 'GSI1PK', KeyType: 'HASH' },
            { AttributeName: 'GSI1SK', KeyType: 'RANGE' },
          ],
          Projection: { ProjectionType: 'ALL' },
        },
        {
          IndexName: 'GSI2',
          KeySchema: [
            { AttributeName: 'GSI2PK', KeyType: 'HASH' },
            { AttributeName: 'GSI2SK', KeyType: 'RANGE' },
          ],
          Projection: { ProjectionType: 'ALL' },
        },
      ],
    })
  );

  for (let i = 0; i < 30; i += 1) {
    const desc = await client.send(new DescribeTableCommand({ TableName: config.tableName }));
    if (desc.Table?.TableStatus === 'ACTIVE') {
      console.log(`Table ${config.tableName} created and ACTIVE.`);
      client.destroy();
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  client.destroy();
  throw new Error(`Timed out waiting for table ${config.tableName} to become ACTIVE`);
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('migrate.js')) {
  ensureTable().catch((err) => {
    console.error('Migration failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

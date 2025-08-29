import { SecretsManagerClient, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import { DynamoDBClient, GetItemCommand, PutItemCommand } from "@aws-sdk/client-dynamodb";
import { unmarshall, marshall } from "@aws-sdk/util-dynamodb";
import fetch from 'node-fetch';

const secretName = "nasa-firms-key";
const dynamoDBTableName = "FirmsCache";
const cacheKeyName = "firms_data_colombia";
const cacheDurationSeconds = 60 * 60 * 3; // 3 horas en segundos

const client = new SecretsManagerClient({ region: "us-east-2" });
const clientDynamoDB = new DynamoDBClient({ region: "us-east-2" });

export const handler = async (event) => {
    try {
		const cacheParams = {
            TableName: dynamoDBTableName,
            Key: marshall({ cacheKey: cacheKeyName }),
        };
		const cachedItem = await clientDynamoDB.send(new GetItemCommand(cacheParams));
		
		if (cachedItem.Item) {
            console.log("Datos obtenidos del caché de DynamoDB.");
            const unmarshalledItem = unmarshall(cachedItem.Item);
            return {
                statusCode: 200,
                headers: {
                    "Content-Type": "application/json",
					"Access-Control-Allow-Origin": "*",
					"Access-Control-Allow-Methods": "GET",
					"Access-Control-Allow-Headers": "Content-Type"
                },
                body: unmarshalledItem.data,
            };
        }
		
		console.log("No hay datos en caché o han expirado. Consumiendo la API de la NASA.");
        const command = new GetSecretValueCommand({ SecretId: secretName });
        const secretResponse = await client.send(command);
        const secret = JSON.parse(secretResponse.SecretString);
        const apiKey = secret.firmsApiKey;

        const params = {
          "SERVICE": "WFS",
          "REQUEST": "GetFeature",
          "VERSION": "2.0.0",
          "TYPENAME": "ms:fires_modis_24hrs",
          "STARTINDEX": "0",
          "COUNT": "1000",
          "SRSNAME": "urn:ogc:def:crs:EPSG::4326",
          "BBOX": "-4.5,-78.0,13.5,-67.0,urn:ogc:def:crs:EPSG::4326", // Solo Colombia más estricto
          "outputformat": "json"
        }
        
        const apiUrl = `https://firms.modaps.eosdis.nasa.gov/mapserver/wfs/South_America/${apiKey}/?${new URLSearchParams(params).toString()}`;

        const response = await fetch(apiUrl);
        if (!response.ok) {
            throw new Error(`Error HTTP: ${response.status}`);
        }
        
        const geojson = await response.json();
		const bodyResponse = JSON.stringify(geojson);
		
		const ttl = Math.floor(new Date().getTime() / 1000) + cacheDurationSeconds;
        const putParams = {
            TableName: dynamoDBTableName,
            Item: marshall({
                cacheKey: cacheKeyName,
                data: bodyResponse,
                ttl: ttl,
            }),
        };
        await clientDynamoDB.send(new PutItemCommand(putParams));

        return {
            statusCode: 200,
            headers: {
                "Content-Type": "application/json",
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Allow-Methods": "GET",
                "Access-Control-Allow-Headers": "Content-Type"
            },
            body: bodyResponse,
        };
    } catch (error) {
        console.error("Error:", error);
        return {
            statusCode: 500,
            body: JSON.stringify({ message: "Internal server error." }),
        };
    }
};
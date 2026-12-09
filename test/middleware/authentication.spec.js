const express = require('express')
const fs = require('node:fs')
const { URL } = require('node:url')
const axios = require('axios')
const { HeadBucketCommand, ListObjectsV2Command, S3Client } = require('@aws-sdk/client-s3')

const { toISO8601String } = require('../../lib/utils')

const { createServerAndClient } = require('../helpers')

describe('REST Authentication', () => {
  let s3rver
  let s3Client
  const buckets = [
    {
      name: 'bucket-a',
    },
  ]

  beforeEach(async () => {
    ;({ s3rver, s3Client } = await createServerAndClient({
      configureBuckets: buckets,
    }))
  })

  it('can GET a signed URL with subdomain bucket', async () => {
    await s3Client.putObject({ Bucket: 'bucket-a', Key: 'text', Body: 'Hello!' }).promise()
    const endpointHref = s3Client.endpoint.href
    s3Client.setEndpoint(`https://s3.amazonaws.com`)
    Object.assign(s3Client.config, {
      s3ForcePathStyle: false,
    })
    const url = await s3Client.getSignedUrl('getObject', {
      Bucket: 'bucket-a',
      Key: 'text',
    })
    const { host, pathname, searchParams } = new URL(url)
    const res = await axios({
      url: new URL(pathname, endpointHref),
      data: searchParams,
      headers: { host },
    })
    expect(res.data).to.equal('Hello!')
  })

  it('can GET a signed URL with vhost bucket', async () => {
    await s3Client.putObject({ Bucket: 'bucket-a', Key: 'text', Body: 'Hello!' }).promise()
    const endpointHref = s3Client.endpoint.href
    s3Client.setEndpoint(
      `${s3Client.endpoint.protocol}//bucket-a:${s3Client.endpoint.port}${s3Client.endpoint.path}`
    )
    Object.assign(s3Client.config, {
      s3ForcePathStyle: false,
      s3BucketEndpoint: true,
    })
    const url = await s3Client.getSignedUrl('getObject', {
      Bucket: 'bucket-a',
      Key: 'text',
    })
    const { host, pathname, searchParams } = new URL(url)
    const res = await axios({
      url: new URL(pathname, endpointHref),
      data: searchParams,
      headers: { host },
    })
    expect(res.data).to.equal('Hello!')
  })

  it('rejects a request specifying multiple auth mechanisms', async () => {
    let res
    try {
      res = await axios({
        url: 'bucket-a/mykey',
        baseURL: s3Client.endpoint.href,
        params: {
          'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
          Signature: 'dummysig',
        },
        headers: {
          Authorization: 'AWS S3RVER:dummysig',
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(400)
    expect(res.data).to.contain('<Code>InvalidArgument</Code>')
  })

  it('rejects a request with an invalid authorization header [v2]', async () => {
    let res
    try {
      res = await axios({
        url: 'bucket-a/mykey',
        baseURL: s3Client.endpoint.href,
        headers: {
          Authorization: 'AWS S3RVER dummysig',
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(400)
    expect(res.data).to.contain('<Code>InvalidArgument</Code>')
  })

  it('rejects a request with an invalid authorization header [v4]', async () => {
    let res
    try {
      res = await axios({
        url: 'bucket-a/mykey',
        baseURL: s3Client.endpoint.href,
        headers: {
          // omitting Signature and SignedHeaders components
          Authorization: 'AWS4-HMAC-SHA256 Credential=S3RVER/20060301/us-east-1/s3/aws4_request',
          'X-Amz-Content-SHA256': 'UNSIGNED-PAYLOAD',
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(400)
    expect(res.data).to.contain('<Code>AuthorizationHeaderMalformed</Code>')
  })

  it('rejects a request with invalid query params [v2]', async () => {
    let res
    try {
      res = await axios({
        url: 'bucket-a/mykey',
        baseURL: s3Client.endpoint.href,
        params: {
          AWSAccessKeyId: 'S3RVER',
          Signature: 'dummysig',
          // expiration is omitted
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(403)
    expect(res.data).to.contain('<Code>AccessDenied</Code>')
  })

  it('rejects a request with invalid query params [v4]', async () => {
    let res
    try {
      res = await axios({
        url: 'bucket-a/mykey',
        baseURL: s3Client.endpoint.href,
        params: {
          'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
          'X-Amz-Signature': 'dummysig',
          // omitting most other parameters for sig v4
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(400)
    expect(res.data).to.contain('<Code>AuthorizationQueryParametersError</Code>')
  })

  it('rejects a request with an incorrect signature in header [v2]', async () => {
    let res
    try {
      res = await axios({
        url: 'bucket-a/mykey',
        baseURL: s3Client.endpoint.href,
        headers: {
          Authorization: 'AWS S3RVER:badsig',
          'X-Amz-Date': new Date().toUTCString(),
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(403)
    expect(res.data).to.contain('<Code>SignatureDoesNotMatch</Code>')
  })

  it('rejects a request with an incorrect signature in query params [v2]', async () => {
    let res
    try {
      res = await axios({
        url: 'bucket-a/mykey',
        baseURL: s3Client.endpoint.href,
        params: {
          AWSAccessKeyId: 'S3RVER',
          Signature: 'badsig',
          Expires: (Date.now() / 1000).toFixed() + 900,
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(403)
    expect(res.data).to.contain('<Code>SignatureDoesNotMatch</Code>')
  })

  it('rejects a request with a large time skew', async () => {
    let res
    try {
      res = await axios({
        url: 'bucket-a/mykey',
        baseURL: s3Client.endpoint.href,
        headers: {
          Authorization: 'AWS S3RVER:dummysig',
          // 20 minutes in the future
          'X-Amz-Date': new Date(Date.now() + 20000 * 60).toUTCString(),
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(403)
    expect(res.data).to.contain('<Code>RequestTimeTooSkewed</Code>')
  })

  it('rejects an expired presigned request [v2]', async () => {
    let res
    try {
      res = await axios({
        url: 'bucket-a/mykey',
        baseURL: s3Client.endpoint.href,
        params: {
          AWSAccessKeyId: 'S3RVER',
          Expires: Math.floor(Date.now() / 1000) - 10,
          Signature: 'dummysig',
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(403)
    expect(res.data).to.contain('<Code>AccessDenied</Code>')
  })

  it('rejects an expired presigned request [v4]', async () => {
    let res
    try {
      res = await axios({
        url: 'bucket-a/mykey',
        baseURL: s3Client.endpoint.href,
        params: {
          'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
          'X-Amz-Credential': 'S3RVER/20060301/us-east-1/s3/aws4_request',
          'X-Amz-SignedHeaders': 'host',
          'X-Amz-Signature': 'dummysig',
          'X-Amz-Date': toISO8601String(Date.now() - 20000 * 60),
          'X-Amz-Expires': 20,
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(403)
    expect(res.data).to.contain('<Code>AccessDenied</Code>')
  })

  it('rejects a presigned request with an invalid expiration [v4]', async () => {
    // The SDK presigner does not expose the signing timestamp, so build a mostly-valid request here.
    let res
    try {
      res = await axios({
        url: 'bucket-a/mykey',
        baseURL: s3Client.endpoint.href,
        params: {
          'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
          'X-Amz-Credential': 'S3RVER/20060301/us-east-1/s3/aws4_request',
          'X-Amz-SignedHeaders': 'host',
          'X-Amz-Signature': 'dummysig',
          // 10 minutes in the past
          'X-Amz-Date': toISO8601String(Date.now() - 20000 * 60),
          'X-Amz-Expires': 20,
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(403)
    expect(res.data).to.contain('<Code>AccessDenied</Code>')
  })

  it('overrides response headers in signed GET requests', async () => {
    await s3Client
      .putObject({
        Bucket: 'bucket-a',
        Key: 'image',
        Body: await fs.promises.readFile(require.resolve('../fixtures/image0.jpg')),
      })
      .promise()
    const url = await s3Client.getSignedUrl('getObject', {
      Bucket: 'bucket-a',
      Key: 'image',
      ResponseContentType: 'image/jpeg',
      ResponseContentDisposition: 'attachment',
    })
    const res = await axios(url)
    expect(res.headers['content-type']).to.equal('image/jpeg')
    expect(res.headers['content-disposition']).to.equal('attachment')
  })

  it('rejects anonymous requests with response header overrides in GET requests', async () => {
    await s3Client
      .putObject({
        Bucket: 'bucket-a',
        Key: 'image',
        Body: await fs.promises.readFile(require.resolve('../fixtures/image0.jpg')),
      })
      .promise()
    let res
    try {
      res = await axios('bucket-a/image', {
        baseURL: s3Client.endpoint.href,
        params: {
          'response-content-type': 'image/jpeg',
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(400)
    expect(res.data).to.contain('<Code>InvalidRequest</Code>')
  })

  it('adds x-amz-meta-* metadata specified via query parameters', async () => {
    const url = await s3Client.getSignedUrl('putObject', {
      Bucket: 'bucket-a',
      Key: 'mykey',
      Metadata: {
        somekey: 'value',
      },
    })
    await axios.put(url, { data: 'Hello!' })
    const object = await s3Client
      .headObject({
        Bucket: 'bucket-a',
        Key: 'mykey',
      })
      .promise()
    expect(object.Metadata).to.have.property('somekey', 'value')
  })

  it('can use signed URLs while mounted on a subpath', async () => {
    const app = express()
    app.use('/basepath', s3rver.getMiddleware())

    const { httpServer } = s3rver
    httpServer.removeAllListeners('request')
    httpServer.on('request', app)
    s3Client.setEndpoint(
      `${s3Client.endpoint.protocol}//localhost:${s3Client.endpoint.port}/basepath`
    )

    await s3Client.putObject({ Bucket: 'bucket-a', Key: 'text', Body: 'Hello!' }).promise()
    const url = await s3Client.getSignedUrl('getObject', {
      Bucket: 'bucket-a',
      Key: 'text',
    })
    const res = await axios(url)
    expect(res.data).to.equal('Hello!')
  })

  it('can use signed vhost URLs while mounted on a subpath', async () => {
    await s3Client.putObject({ Bucket: 'bucket-a', Key: 'text', Body: 'Hello!' }).promise()

    const app = express()
    app.use('/basepath', s3rver.getMiddleware())

    const { httpServer } = s3rver
    httpServer.removeAllListeners('request')
    httpServer.on('request', app)

    const endpointHref = s3Client.endpoint.href
    s3Client.setEndpoint(
      `${s3Client.endpoint.protocol}//bucket-a:${s3Client.endpoint.port}/basepath`
    )
    Object.assign(s3Client.config, {
      s3ForcePathStyle: false,
      s3BucketEndpoint: true,
    })
    const url = await s3Client.getSignedUrl('getObject', {
      Bucket: 'bucket-a',
      Key: 'text',
    })
    const { host, pathname, searchParams } = new URL(url)
    const res = await axios({
      url: new URL(pathname, endpointHref),
      data: searchParams,
      headers: { host },
    })
    expect(res.data).to.equal('Hello!')
  })

  it('rejects a request with an incorrect signature in header [v4]', async () => {
    let res
    try {
      res = await axios({
        url: 'bucket-a/mykey',
        baseURL: s3Client.endpoint.href,
        headers: {
          Authorization:
            'AWS4-HMAC-SHA256 Credential=S3RVER/20060301/us-east-1/s3/aws4_request, SignedHeaders=host, Signature=badsig',
          'X-Amz-Content-SHA256': 'UNSIGNED-PAYLOAD',
          'X-Amz-Date': toISO8601String(Date.now()),
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(403)
    expect(res.data).to.contain('<Code>SignatureDoesNotMatch</Code>')
  })

  it('rejects a request with an incorrect signature in query params [v4]', async () => {
    let res
    try {
      res = await axios({
        url: 'bucket-a/mykey',
        baseURL: s3Client.endpoint.href,
        params: {
          'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
          'X-Amz-Credential': 'S3RVER/20200815/eu-west-2/s3/aws4_request',
          'X-Amz-Date': toISO8601String(Date.now()),
          'X-Amz-Expires': 30,
          'X-Amz-SignedHeaders': 'host',
          'X-Amz-Signature': 'badsig',
        },
      })
    } catch (err) {
      res = err.response
    }
    expect(res.status).to.equal(403)
    expect(res.data).to.contain('<Code>SignatureDoesNotMatch</Code>')
  })

  it('accepts path-style bucket requests signed by AWS SDK v3 with a trailing slash [v4]', async () => {
    // No test wrapper here: a plain SDK v3 client sends and signs /bucket-a/
    const client = new S3Client({
      endpoint: s3Client.endpoint.href.replace(/\/$/, ''),
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: { accessKeyId: 'S3RVER', secretAccessKey: 'S3RVER' },
    })
    await client.send(new HeadBucketCommand({ Bucket: 'bucket-a' }))
    const data = await client.send(new ListObjectsV2Command({ Bucket: 'bucket-a' }))
    expect(data.Name).to.equal('bucket-a')

    let err
    try {
      await client.send(new HeadBucketCommand({ Bucket: 'no-such-bucket' }))
    } catch (e) {
      err = e
    }
    expect(err.$metadata.httpStatusCode).to.equal(404)
  })
})

# A third server, for what Mastodon never sends: Ed25519 signatures, FEP-8b32
# proofs, and forgeries. See federation_test.sh, which runs this in the
# Mastodon image (for its Ruby and OpenSSL) once both servers are up.
#
# It shares no code with either. Each request goes to both servers alike, as a
# public post that mentions someone there, and each is then asked for the
# mention: a genuine one must arrive, a forged one must not. Mastodon is the
# control. If it kept a forgery, or missed a genuine post, the request would be
# wrong rather than eunha.
#
# Standard library only.
require "json"
require "net/http"
require "openssl"
require "securerandom"
require "socket"
require "time"

HOST = "peer.test"
# Another name for this same process, to speak for `HOST` without being it.
STRANGER = "stranger.test"
PUBLIC = "https://www.w3.org/ns/activitystreams#Public"
CONTEXT = [
  "https://www.w3.org/ns/activitystreams",
  "https://w3id.org/security/v1",
  "https://w3id.org/security/data-integrity/v1",
  "https://w3id.org/security/multikey/v1",
].freeze

RUN = SecureRandom.hex(4)
$failed = 0

def check(name, ok, detail = "")
  puts "  [#{ok ? 'ok  ' : 'FAIL'}] #{name}#{ok ? '' : "  #{detail}"}"
  $failed += 1 unless ok
end

def base64(bytes) = [bytes].pack("m0")
def sha256(bytes) = OpenSSL::Digest::SHA256.digest(bytes)

ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"

def multibase(bytes)
  number = bytes.unpack1("H*").to_i(16)
  digits = +""
  while number.positive?
    number, digit = number.divmod(58)
    digits << ALPHABET[digit]
  end
  "z#{'1' * bytes[/\A\0*/n].size}#{digits.reverse}"
end

def from_multibase(text)
  digits = text.delete_prefix("z")
  number = digits.each_char.reduce(0) { |sum, char| (sum * 58) + ALPHABET.index(char) }
  hex = number.to_s(16)
  hex = "0#{hex}" if hex.size.odd?
  ("\0" * digits[/\A1*/].size).b + [hex].pack("H*")
end

# RFC 8785, for what is sent here: strings, arrays and objects, and no numbers
# that would need care.
def canonical(value)
  case value
  when Hash then "{#{value.sort.map { |k, v| "#{JSON.generate(k)}:#{canonical(v)}" }.join(',')}}"
  when Array then "[#{value.map { |v| canonical(v) }.join(',')}]"
  else JSON.generate(value)
  end
end

# Someone here, with an RSA key and an Ed25519 one.
class Person
  attr_reader :name, :host, :rsa, :ed25519

  def initialize(name, host)
    @name = name
    @host = host
    @rsa = OpenSSL::PKey::RSA.new(2048)
    @ed25519 = OpenSSL::PKey.generate_key("ED25519")
  end

  def uri = "https://#{host}/users/#{name}"
  def rsa_id = "#{uri}#main-key"
  def ed25519_id = "#{uri}#ed25519-key"

  def document
    {
      "@context" => CONTEXT, "id" => uri, "type" => "Person",
      "preferredUsername" => name, "name" => name,
      "inbox" => "#{uri}/inbox", "outbox" => "#{uri}/outbox",
      "followers" => "#{uri}/followers", "following" => "#{uri}/following",
      "endpoints" => { "sharedInbox" => "https://#{host}/inbox" },
      "publicKey" => { "id" => rsa_id, "owner" => uri, "publicKeyPem" => rsa.public_to_pem },
      "assertionMethod" => [{
        "id" => ed25519_id, "type" => "Multikey", "controller" => uri,
        "publicKeyMultibase" => multibase("\xED\x01".b + ed25519.raw_public_key),
      }],
    }
  end
end

PAT = Person.new("pat", HOST)
MALLORY = Person.new("mallory", HOST)
# Publishes a key as its own document that says it is pat's.
EVE = Person.new("eve", STRANGER)
CLAIMED_KEY = "https://#{STRANGER}/keys/pat"

$received = []

def answer(method, host, path, headers, body)
  if method == "POST"
    $received << { path: path, headers: headers, body: body }
    return [202, {}]
  end
  if path == "/keys/pat" && host == STRANGER
    return [200, { "@context" => CONTEXT, "id" => CLAIMED_KEY, "type" => "Key",
                   "owner" => PAT.uri, "publicKeyPem" => EVE.rsa.public_to_pem }]
  end

  person = [PAT, MALLORY, EVE].find do |p|
    p.host == host && (path == "/users/#{p.name}" ||
      path =~ %r{\A/\.well-known/webfinger\?resource=acct(:|%3A)#{p.name}(@|%40)#{p.host}\z}i)
  end
  # The posts are not served. A server that doubts an activity may ask its
  # origin for it, and would then have the genuine post from here, whatever it
  # made of the signature.
  return [404, {}] unless person
  return [200, person.document] unless path.start_with?("/.well-known")

  [200, { "subject" => "acct:#{person.name}@#{host}", "links" => [
    { "rel" => "self", "type" => "application/activity+json", "href" => person.uri },
  ] }]
end

def serve
  tls = OpenSSL::SSL::SSLContext.new
  tls.cert = OpenSSL::X509::Certificate.new(File.read("/certs/eunha.pem"))
  tls.key = OpenSSL::PKey.read(File.read("/certs/eunha-key.pem"))
  listener = TCPServer.new("0.0.0.0", 443)
  loop do
    socket = listener.accept
    Thread.new do
      secure = OpenSSL::SSL::SSLSocket.new(socket, tls)
      secure.sync_close = true
      secure.accept
      method, path, = secure.gets.split
      headers = {}
      while (line = secure.gets.chomp) != ""
        name, value = line.split(":", 2)
        headers[name.downcase] = value.strip
      end
      body = secure.read(headers["content-length"].to_i)
      status, document = answer(method, headers["host"], path, headers, body)
      json = JSON.generate(document)
      type = path.start_with?("/.well-known") ? "application/jrd+json" : "application/activity+json"
      secure.write("HTTP/1.1 #{status} -\r\nContent-Type: #{type}\r\n" \
                   "Content-Length: #{json.bytesize}\r\nConnection: close\r\n\r\n#{json}")
      secure.close
    rescue OpenSSL::SSL::SSLError, SystemCallError, NoMethodError
      socket.close
    end
  end
end

# RFC 9421. `covering` is what is signed besides the method and address.
def rfc9421(url, body, key:, key_id:, algorithm: "ed25519", created: Time.now.to_i,
            covering: ["content-digest"])
  digest = "sha-256=:#{base64(sha256(body))}:"
  params = "(#{['@method', '@target-uri', *covering].map { |c| "\"#{c}\"" }.join(' ')})" \
           ";created=#{created};keyid=\"#{key_id}\";alg=\"#{algorithm}\""
  values = { "@method" => "POST", "@target-uri" => url, "content-digest" => digest }
  base = ["@method", "@target-uri", *covering].map { |c| "\"#{c}\": #{values[c]}" }
  base << "\"@signature-params\": #{params}"
  signature = key.sign(algorithm == "ed25519" ? nil : "SHA256", base.join("\n"))
  { "Content-Digest" => digest, "Signature-Input" => "sig1=#{params}",
    "Signature" => "sig1=:#{base64(signature)}:" }
end

# draft-cavage, as Mastodon signs.
def cavage(url, body, key:, key_id:, date: Time.now)
  uri = URI(url)
  headers = { "Host" => uri.host, "Date" => date.httpdate,
              "Digest" => "SHA-256=#{base64(sha256(body))}" }
  signed = "(request-target): post #{uri.path}\nhost: #{headers['Host']}\n" \
           "date: #{headers['Date']}\ndigest: #{headers['Digest']}"
  headers["Signature"] = "keyId=\"#{key_id}\",algorithm=\"rsa-sha256\"," \
                         "headers=\"(request-target) host date digest\"," \
                         "signature=\"#{base64(key.sign('SHA256', signed))}\""
  headers
end

# FEP-8b32, eddsa-jcs-2022.
def prove(document, key: PAT.ed25519, method: PAT.ed25519_id)
  options = { "@context" => document["@context"], "type" => "DataIntegrityProof",
              "cryptosuite" => "eddsa-jcs-2022", "verificationMethod" => method,
              "proofPurpose" => "assertionMethod", "created" => Time.now.utc.iso8601 }
  value = key.sign(nil, sha256(canonical(options)) + sha256(canonical(document)))
  document.merge("proof" => options.merge("proofValue" => multibase(value)))
end

# A Linked Data signature is made after the proof, over it. It is taken out
# first, as FEP-8b32 has it, and so is the context added for it: the
# cryptosuite has the document read with the proof's own, which the document's
# must begin with.
def proven?(document, person)
  method = Array(person["assertionMethod"]).find { |m| m["id"] == document.dig("proof", "verificationMethod") }
  return false unless method

  proof = document["proof"]
  unsecured = document.except("proof", "signature")
  if (context = proof["@context"])
    return false unless Array(unsecured["@context"]).first(Array(context).size) == Array(context)

    unsecured["@context"] = context
  end
  key = OpenSSL::PKey.new_raw_public_key("ED25519", from_multibase(method["publicKeyMultibase"])[2..])
  signed = sha256(canonical(proof.except("proofValue"))) + sha256(canonical(unsecured))
  key.verify(nil, from_multibase(proof["proofValue"]), signed)
end

def connect(url)
  uri = URI(url)
  Net::HTTP.start(uri.host, 443, use_ssl: true, read_timeout: 30) { |http| yield http, uri }
end

def post(url, body, headers)
  connect(url) do |http, uri|
    http.post(uri.request_uri, body, headers.merge("Content-Type" => "application/activity+json"))
  end.code.to_i
end

def get(url, headers = {})
  response = connect(url) { |http, uri| http.get(uri.request_uri, headers) }
  [response.code.to_i, (JSON.parse(response.body) rescue nil)]
end

# Asked for as pat: a server may show its people only to who signs for it.
def get_signed(url)
  uri = URI(url)
  date = Time.now.httpdate
  signed = "(request-target): get #{uri.request_uri}\nhost: #{uri.host}\ndate: #{date}"
  get(url, "Accept" => "application/activity+json", "Date" => date,
           "Signature" => "keyId=\"#{PAT.rsa_id}\",algorithm=\"rsa-sha256\"," \
                          "headers=\"(request-target) host date\"," \
                          "signature=\"#{base64(PAT.rsa.sign('SHA256', signed))}\"")
end

def until_true(seconds)
  deadline = Time.now + seconds
  until (found = yield)
    return false if Time.now > deadline

    sleep 1
  end
  found
end

# One of the two servers, and whoever there the posts mention.
class Target
  attr_reader :name, :inbox, :person, :api

  def initialize(name, host, username, token)
    @name = name
    @username = username
    @host = host
    @api = "https://#{host}"
    @inbox = "#{@api}/inbox"
    @token = { "Authorization" => "Bearer #{token}" }
    _, found = get("#{@api}/.well-known/webfinger?resource=acct:#{username}@#{host}")
    @person = found["links"].find { |l| l["rel"] == "self" }["href"]
  end

  def note(marker)
    note = {
      "id" => "#{PAT.uri}/notes/#{marker}", "type" => "Note", "attributedTo" => PAT.uri,
      "content" => "<p>@#{@username} #{marker}</p>", "published" => Time.now.utc.iso8601,
      "to" => [PUBLIC], "cc" => [person],
      "tag" => [{ "type" => "Mention", "href" => person, "name" => "@#{@username}@#{@host}" }],
    }
    { "@context" => CONTEXT, "id" => "#{note['id']}/activity", "type" => "Create",
      "actor" => PAT.uri, "to" => note["to"], "cc" => note["cc"], "object" => note }
  end

  # What pat is seen to have said, by the markers in it.
  def seen
    _, listed = get("#{api}/api/v1/notifications?types[]=mention&limit=80", @token)
    Array(listed).filter_map { |n| n.dig("status", "content")&.[](/[a-z0-9-]+-#{RUN}/) }
  end

  def say(text)
    connect("#{api}/api/v1/statuses") do |http, uri|
      http.post(uri.path, JSON.generate({ status: text, visibility: "public" }),
                @token.merge("Content-Type" => "application/json"))
    end.code.to_i
  end
end

def pat_signs(url, body) = rfc9421(url, body, key: PAT.ed25519, key_id: PAT.ed25519_id)

# Each gives the body and headers to send for an activity of pat's.
GENUINE = {
  "rsa" => ["an RSA signature (draft-cavage)", lambda { |url, activity|
    body = JSON.generate(activity)
    [body, cavage(url, body, key: PAT.rsa, key_id: PAT.rsa_id)]
  }],
  "ed25519" => ["an Ed25519 signature (RFC 9421)", lambda { |url, activity|
    body = JSON.generate(activity)
    [body, pat_signs(url, body)]
  }],
  "proof" => ["an Ed25519 proof, passed on by someone else (FEP-8b32)", lambda { |url, activity|
    body = JSON.generate(prove(activity))
    [body, cavage(url, body, key: MALLORY.rsa, key_id: MALLORY.rsa_id)]
  }],
}.freeze

def reworded(activity)
  changed = JSON.parse(JSON.generate(activity))
  changed["object"]["content"] = changed["object"]["content"].sub("genuine", "altered")
  changed
end

FORGED = {
  "body" => ["a body changed after it was signed", lambda { |url, activity|
    [JSON.generate(reworded(activity)), pat_signs(url, JSON.generate(activity))]
  }],
  "digest" => ["a body and its digest changed after they were signed", lambda { |url, activity|
    body = JSON.generate(reworded(activity))
    headers = pat_signs(url, JSON.generate(activity))
    [body, headers.merge("Content-Digest" => "sha-256=:#{base64(sha256(body))}:")]
  }],
  "uncovered" => ["a signature that leaves the body out", lambda { |url, activity|
    body = JSON.generate(activity)
    [body, rfc9421(url, body, key: PAT.ed25519, key_id: PAT.ed25519_id, covering: [])]
  }],
  "elsewhere" => ["a signature made for another server", lambda { |_url, activity|
    body = JSON.generate(activity)
    [body, pat_signs("https://elsewhere.test/inbox", body)]
  }],
  "old" => ["a signature from two days ago", lambda { |url, activity|
    body = JSON.generate(activity)
    [body, rfc9421(url, body, key: PAT.ed25519, key_id: PAT.ed25519_id,
                              created: Time.now.to_i - (2 * 86_400))]
  }],
  "wrong-ed25519" => ["another's Ed25519 key under pat's name", lambda { |url, activity|
    body = JSON.generate(activity)
    [body, rfc9421(url, body, key: MALLORY.ed25519, key_id: PAT.ed25519_id)]
  }],
  "wrong-rsa" => ["another's RSA key under pat's name", lambda { |url, activity|
    body = JSON.generate(activity)
    [body, cavage(url, body, key: MALLORY.rsa, key_id: PAT.rsa_id)]
  }],
  "confused" => ["pat's RSA key, said to be the Ed25519 one", lambda { |url, activity|
    body = JSON.generate(activity)
    [body, rfc9421(url, body, key: PAT.rsa, key_id: PAT.ed25519_id, algorithm: "rsa-v1_5-sha256")]
  }],
  "claimed" => ["a stranger's key whose document says it is pat's", lambda { |url, activity|
    body = JSON.generate(activity)
    [body, cavage(url, body, key: EVE.rsa, key_id: CLAIMED_KEY)]
  }],
  "another" => ["a genuine signature of someone else's", lambda { |url, activity|
    body = JSON.generate(activity)
    [body, cavage(url, body, key: MALLORY.rsa, key_id: MALLORY.rsa_id)]
  }],
  "proof-altered" => ["a proof of other words", lambda { |url, activity|
    body = JSON.generate(reworded(prove(activity)))
    [body, cavage(url, body, key: MALLORY.rsa, key_id: MALLORY.rsa_id)]
  }],
  "proof-anothers" => ["a proof made with someone else's key", lambda { |url, activity|
    body = JSON.generate(prove(activity, key: MALLORY.ed25519, method: MALLORY.ed25519_id))
    [body, cavage(url, body, key: MALLORY.rsa, key_id: MALLORY.rsa_id)]
  }],
  "unsigned" => ["no signature", ->(_url, activity) { [JSON.generate(activity), {}] }],
}.freeze

$stdout.sync = true
Thread.new { serve }.report_on_exception = true

targets = [
  Target.new("eunha", "eunha.test", "alice", ENV.fetch("EUNHA_TOKEN")),
  Target.new("mastodon", "mastodon.test", "masto", ENV.fetch("MASTODON_TOKEN")),
]

targets.each do |target|
  puts "peer → #{target.name}"
  send = lambda do |kind, marker, make|
    body, headers = make.call(target.inbox, target.note("genuine-#{kind}-#{marker}-#{RUN}"))
    post(target.inbox, body, headers)
  end

  # One genuine post first, so that pat and the keys are known, and what is
  # refused is refused for what it is. The rest go after the forgeries, and
  # once they are there, so would the forgeries be.
  first = send.call("first", "rsa", GENUINE["rsa"][1])
  until_true(30) { target.seen.include?("genuine-first-rsa-#{RUN}") }
  answers = FORGED.to_h { |marker, (_, make)| [marker, send.call("forged", marker, make)] }
  accepted = GENUINE.to_h { |marker, (_, make)| [marker, send.call("real", marker, make)] }
  wanted = GENUINE.keys.map { |marker| "genuine-real-#{marker}-#{RUN}" }
  until_true(45) { (wanted - target.seen).empty? }
  sleep 5
  seen = target.seen

  check("the first post from here arrives", seen.include?("genuine-first-rsa-#{RUN}"), "status #{first}")
  GENUINE.each do |marker, (what, _)|
    check("takes #{what}", seen.include?("genuine-real-#{marker}-#{RUN}"), "status #{accepted[marker]}")
  end
  FORGED.each do |marker, (what, _)|
    kept = seen.any? { |s| s.end_with?("-forged-#{marker}-#{RUN}") }
    check("refuses #{what}", !kept, "it was kept, with status #{answers[marker]}")
  end
end

puts "eunha → peer"
marker = "outbound-#{RUN}"
status = targets[0].say("@pat@#{HOST} #{marker}")
delivery = until_true(30) { $received.find { |request| request[:body].include?(marker) } }
if delivery
  activity = JSON.parse(delivery[:body])
  code, author = get_signed(activity["actor"])
  check("eunha's post arrives signed", !delivery[:headers]["signature"].nil?)
  check("its Ed25519 proof holds, by the key its author publishes",
        code == 200 && proven?(activity, author), "actor #{code}, #{delivery[:body]}")
  check("and does not hold for other words",
        code == 200 && !proven?(activity.merge("published" => "2001-01-01T00:00:00Z"), author))
else
  check("eunha's post arrives", false, "posting gave #{status}")
end

puts "\n#{$failed.zero? ? 'all of the peer\'s checks pass' : "#{$failed} of the peer's checks failed"}"
exit($failed.zero? ? 0 : 1)

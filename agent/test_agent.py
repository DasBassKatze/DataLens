import json
import unittest
from unittest.mock import patch
import agent

class ConnectorTests(unittest.TestCase):
    def test_valid_server_https(self):
        self.assertEqual(agent.check_server('https://datasets.example.com/'), 'https://datasets.example.com')
    def test_no_plaintext_public_server(self):
        for value in ['http://example.com','file:///etc/passwd','https://user:pass@example.com','https://example.com/path','https://example.com?token=secret','https://example.com#fragment']:
            with self.subTest(value=value), self.assertRaises(ValueError):
                agent.check_server(value)
    def test_only_local_ollama(self):
        for value in ['http://169.254.169.254','https://cloud.example.com','http://evil.example.com','http://user@127.0.0.1','http://127.0.0.1/api/chat','file:///secret']:
            with self.subTest(value=value), self.assertRaises(ValueError):
                agent.check_ollama(value)
        self.assertEqual(agent.check_ollama('http://127.0.0.1:11434'), 'http://127.0.0.1:11434')
    def job(self):
        return {'id':'00000000-0000-4000-8000-000000000001','lease':'a'*64,'messages':[{'role':'system','content':'table-only'},{'role':'user','content':'sort'}],'format':{'type':'object'}}
    def test_inference_no_tools_no_stream_and_bounded_context(self):
        with patch('agent.call',return_value={'message':{'content':'{"message":"ok","operations":[]}'}}) as call:
            result=agent.infer(self.job(),'http://127.0.0.1:11434','qwen3.5:9b-q4_K_M')
            args=call.call_args.args
            self.assertEqual(args[0],'http://127.0.0.1:11434/api/chat')
            self.assertEqual(args[1]['options']['num_ctx'],8192)
            self.assertEqual(args[1]['options']['num_predict'],2048)
            self.assertFalse(args[1]['think'])
            self.assertNotIn('tools',args[1])
            self.assertEqual(result['operations'],[])
    def test_no_shell_or_arbitrary_endpoint_from_job(self):
        job=self.job();job['command']='rm -rf /';job['url']='http://169.254.169.254'
        with patch('agent.call') as call,self.assertRaises(ValueError):
            agent.infer(job,'http://127.0.0.1:11434','qwen')
        call.assert_not_called()
    def test_malformed_messages(self):
        job=self.job();job['messages']=[{'role':'tool','content':'exec'}]
        with self.assertRaises(ValueError):
            agent.infer(job,'http://127.0.0.1:11434','qwen')
    def test_model_output_is_never_executed(self):
        with patch('agent.call',return_value={'message':{'content':'__import__("os").system("id")'}}),self.assertRaises(json.JSONDecodeError):
            agent.infer(self.job(),'http://127.0.0.1:11434','qwen')
    def test_redirects_rejected(self):
        with self.assertRaises(ValueError):
            agent.NoRedirect().redirect_request(None,None,302,'',{},'https://evil.example')

if __name__=='__main__':
    unittest.main()
